// js/CNC/CncController.js
import {ConfigPanel} from './ConfigPanel.js';
import {MachineConfig} from './MachineConfig.js';
import {GcodeViewer3D} from "./GcodeViewer3D.js";

const GRBL_ERROR_DESCRIPTIONS = {
    1: 'Ожидалась буква команды G-кода (G, M, X, Y, Z...)',
    2: 'Неверный формат числового значения',
    3: 'Неизвестная системная команда GRBL ($)',
    4: 'Ожидалось положительное значение',
    5: 'Цикл поиска дома ($H) не включён в настройках ($22=0)',
    6: 'Время шагового импульса ($0) должно быть не менее 3 мкс',
    7: 'Ошибка чтения EEPROM — восстановлены настройки по умолчанию',
    8: 'Команда $ разрешена только в состоянии IDLE (простой)',
    9: 'Команда G-кода заблокирована в состоянии ALARM или JOG',
    10: 'Программные лимиты ($20) невозможны без включённого поиска дома ($22)',
    11: 'Превышена максимальная длина строки (более 80 символов)',
    12: 'Частота шагов превышает максимум контроллера (проверьте $100-$103 и $110-$113)',
    13: 'Не закрыта защитная дверца (Door)',
    14: 'Длина строки превысила размер буфера EEPROM',
    15: 'Цель перемещения выходит за пределы рабочего поля (Soft Limit)',
    16: 'Неверная команда ручного перемещения JOG ($J=)',
    17: 'Режим лазера ($32=1) требует настройки ШИМ',
    20: 'Неподдерживаемая или неверная команда G-кода (проверьте синтаксис и латиницу)',
    21: 'В одной строке указаны две конфликтующие команды из одной модальной группы',
    22: 'Не задана скорость подачи (F) или указано F0',
    23: 'Команда требует целого числового значения',
    24: 'В одной строке указаны две команды, использующие координаты осей',
    25: 'Повтор слова G-кода в одной строке',
    26: 'В команде отсутствуют координаты осей',
    27: 'Неверный номер строки (N)',
    28: 'В команде отсутствует обязательный параметр (P или L)',
    29: 'Неподдерживаемая система координат (G59.1–G59.3)',
    30: 'Команда G53 разрешена только с G0 или G1',
    31: 'Указаны лишние координаты осей без команды движения',
    32: 'Для дуги G2/G3 не указаны координаты в выбранной плоскости',
    33: 'Неверная геометрия дуги G2/G3 (не совпадают начальный и конечный радиусы)',
    34: 'Ошибка расчёта радиуса дуги (R)',
    35: 'Для дуги G2/G3 отсутствуют смещения центра I, J или K',
    36: 'Неиспользуемые слова параметров в строке',
    37: 'Смещение длины инструмента G43.1 назначено на неверную ось',
    38: 'Номер инструмента превышает максимальное значение'
};

//const VALID_MODES = ['laser', 'mill', 'foam'];
const VALID_MODES = ['laser', 'mill', 'foam', 'printer'];

export class CncController {
    webkitAudioContext;

    /**
     * @param {HTMLElement|string} parentElement
     * @param {Object} [options]
     * @param {'laser'|'mill'|'foam'} [options.mode='laser'] Режим работы панели ('foam' не записывается в EEPROM)
     * @param {number} [options.maxPowerS=1000] Максимальное значение S ($30 в GRBL) для лазера/накала
     * @param {string} [options.templateFileName='./cncUnifiedPanel.html'] Имя HTML-шаблона единой панели
     */
    constructor(parentElement, options = {}) {
        this.parent = typeof parentElement === 'string'
            ? document.getElementById(parentElement)
            : parentElement;

        if (!this.parent) {
            console.error('CncController: Родительский элемент не найден');
            return;
        }

        this.preflightRules = {
            feed: {enabled: true, critical: true},  // Отсутствие подачи F или F <= 0 (error:22)
            bounds: {enabled: true, critical: true},  // Выход за рабочее поле ($130-$133) с учётом MPos/WCO
            axes: {enabled: true, critical: true},  // Несовпадение количества осей или буквы 4-й оси
            arcs: {enabled: true, critical: true},  // Ошибка радиусов дуг G2/G3 (error:33)
            syntax: {enabled: true, critical: true},  // Длина строки > 80 симв. и неподдерживаемые G/M
            units: {enabled: true, critical: false}, // Дюймы G20 вместо мм G21
            spindle: {enabled: true, critical: false}  // Превышение мощности S > $30 или нет M3/M4
        };
        this._waitingMotionFinish = false;

        this._estimatedTotalSec = 0;
        this._jobStartTime = null;
        this._jobPausedAt = null;
        this._jobAccumulatedPauseMs = 0;
        this._jobTimerInterval = null;

        // Восстанавливаем сохранённый режим станка с приоритетом над options.mode
        const savedPrefs = this.loadWorkspacePreferences();

        this.mirrorFoamX = (savedPrefs && typeof savedPrefs.mirrorFoamX === 'boolean')
            ? savedPrefs.mirrorFoamX
            : Boolean(options.mirrorFoamX);

        this.mode = (savedPrefs && VALID_MODES.includes(savedPrefs.mode))
            ? savedPrefs.mode
            : (VALID_MODES.includes(options.mode) ? options.mode : 'laser');

        const savedOpacity = Number(localStorage.getItem('cnc_printer_future_opacity'));
        this.printerFutureOpacity = Number.isFinite(savedOpacity)
            ? Math.max(0, Math.min(1, savedOpacity))
            : 0.25; // По умолчанию 25% прозрачности для непройденной траектории


        this.templateFileName = options.templateFileName || './cncUnifiedPanel.html';
        this.maxPowerS = Number(options.maxPowerS) || 1000;

        // Параметры осей и прошивки (обновляются при подключении через $I и $$)
        this.axisCount = 4;
        this.axisNames = ['X', 'Y', 'Z', 'A'];
        this.firmwareName = '';
        this.firmwareVersion = '';
        this.hasGangedAxes = false;
        this._hasExplicitAxes = false;
        this._probeAxisResolve = null;

        // Ёмкость буферов контроллера (обновляется из $I -> [OPT:...])
        this.rxBufferSize = 127;     // Безопасный дефолт для Arduino GRBL (128 - 1)
        this.plannerBlocks = 15;     // Размер буфера планировщика в кадрах

        // COM-порт и потоки ввода/вывода
        this.port = null;
        this.reader = null;
        this.writer = null;
        this.isConnected = false;
        this.readLoopActive = false;

        // Состояние контроллера (поддержка до 4 осей: X, Y, Z, A)
        this.state = 'OFFLINE';
        this.rawSubState = '';
        this._lastStatusAt = 0;
        this.mpos = {x: 0, y: 0, z: 0, a: 0};
        this.wco = {x: 0, y: 0, z: 0, a: 0};
        this.wpos = {x: 0, y: 0, z: 0, a: 0};
        this.overrides = {feed: 100, rapid: 100, spindle: 100};

        // Состояние пенореза / лазера / фрезера
        this.syncJog = false;
        this._userSyncJog = false;
        this.enableJog = false;
        this.wirePowerPercent = 70;
        this.laserPowerPercent = 50;

        // Режим аварийного отвода струны / инструмента
        this.isEmergencyJog = false;
        this.emergencyFeed = 200; // Предварительно заданная аварийная скорость (мм/мин)
        this._prevSyncJogState = false;

        // Стоп/старт для JOG
        this._jogTargets = {1: null, 2: null};
        this._jogWasCanceled = false;

        // Параметры JOG и буферизованного потока G-кода (Character Counting)
        this.jogSteps = {X: 1, Y: 1, Z: 1, A: 1};
        this.statusTimer = null;
        this.gcodeQueue = [];
        this.totalLines = 0;
        this.sentLines = 0;
        this.ackedLines = 0;
        this.inFlightLengths = [];


        this.inFlightItems = []; // вместо this.inFlightLengths = [];
        this.bytesInFlight = 0;


        this.bytesInFlight = 0;
        this.isStreaming = false;
        this._fillingBuffer = false;

        // Состояние паузы с возможностью отъезда (Jog on Pause)
        this.isPausedWithJog = false;
        this._pauseSnapshot = null; // { wpos, sValue, mode }

        // Конфигурация станка (EEPROM GRBL/grblHAL)
        this.machine = new MachineConfig();
        this._readingConfig = false;
        this._silentConfig = false;
        this._tempConfig = {};
        this._onConfigReady = null;

        // Флаги чтения системной информации ($I)
        this._readingBuildInfo = false;
        this._silentBuildInfo = false;
        this._onBuildInfoReady = null;

        // Флаг чтения G59 ($#)
        this._onG59Ready = null;

        // Редактор G-кода Ace
        this.gcodeEditor = null;
        this.aceResizeObserver = null;
        this._sentMarkers = [];
        this._activeLineMarker = null;

        let savedFoamDims = null;
        try {
            savedFoamDims = JSON.parse(localStorage.getItem('cnc_foam_dimensions'));
        } catch {
            savedFoamDims = null;
        }

        const initialWidth = Number(options.foamDimensions?.width)
            || Number(options.foamSpanX)
            || Number(savedFoamDims?.width)
            || Number(localStorage.getItem('cnc_foam_span_x'))
            || 500;

        this.foamDimensions = {
            width: initialWidth,
            length: Number(options.foamDimensions?.length) || Number(savedFoamDims?.length) || 1000,
            height: Number(options.foamDimensions?.height) || Number(savedFoamDims?.height) || 500
        };
        this.foamSpanX = this.foamDimensions.width;

        this.loadStyles();
        this.init();
    }

    async openConfigPanel() {

        if (this._jobStartTime) {
            this._updateJobTimerUI(!this.isStreaming && !this._waitingMotionFinish);
        }


        const savedGcode = this.gcodeEditor?.getValue?.() || '';

        const panel = new ConfigPanel(this, async () => {
            await this.init();
            this.setBadgeState(this.state);
            this.updateConnectionUI(this.isConnected);
            this.updateEnableJogUI();
            this.updateLaserModeUI();
            this.updateHomingUI();
            this.updateDroUI();
            this.applyAxisLayoutUI();
            if (savedGcode && this.gcodeEditor) {
                this.gcodeEditor.setValue(savedGcode, -1);
                this.updateGcodeStatsUI();
            }
        });

        await panel.open();
    }

    loadStyles() {
        if (document.getElementById('cnc-panel-stylesheet')) return;

        const link = document.createElement('link');
        link.id = 'cnc-panel-stylesheet';
        link.rel = 'stylesheet';
        link.href = new URL('./cncPanel.css', import.meta.url).href;
        document.head.appendChild(link);
    }

    getTemplateFileName() {
        return this.templateFileName;
    }

    /**
     * Переключение режима панели: 'laser' | 'mill' | 'foam'.
     * В режимах 'laser' и 'mill' при необходимости синхронизируется параметр $32 в EEPROM.
     * В режиме 'foam' запись в EEPROM контроллера НЕ выполняется.
     */
    async setMode(newMode, {syncFirmware = true} = {}) {
        if (!VALID_MODES.includes(newMode)) return;

        if (this.isStreaming) {
            this.appendLog('[WARN] Нельзя переключать режим работы во время выполнения программы.', '#f6be04');
            return;
        }

        const prevMode = this.mode;
        this.mode = newMode;
        this.saveWorkspacePreferences();


        // При выходе из пенореза сбрасываем его специфичные состояния JOG
        if (prevMode === 'foam' && newMode !== 'foam') {
            this.syncJog = false;
            this._jogTargets = {1: null, 2: null};
            this.ui?.['btn-sync-jog']?.classList.remove('sync-active');
            this.ui?.['crosses-wrapper']?.classList.remove('sync-active');
        }


        // Запись $32 только для Лазера ($32=1) и Фрезера ($32=0), но НИКОГДА для Пенореза
        if (syncFirmware && (newMode === 'laser' || newMode === 'mill')) {
            const target32 = newMode === 'laser' ? 1 : 0;
            const current32 = Number(this.machine?.raw?.[32] ?? (this.machine?.spindle?.laserMode ? 1 : 0));

            if (this.isConnected && current32 !== target32) {
                await this.sendLine(`$32=${target32}`);
                this.machine?.updateFromRaw({32: target32});
            }
        }

        // Настройка синхронного JOG при входе в Пенорез
        if (newMode === 'foam') {
            if (this.axisCount < 4) {
                this.setSyncJog(true);
            } else {
                this.setSyncJog(Boolean(this._userSyncJog));
            }
        }

        this.updateModeSwitcherUI();
        this.updateJogLayoutUI();
        this.updateLaserModeUI();
        this.applyAxisLayoutUI();
        this.updateDroUI();
        this.updateGcodeStatsUI();

        const modeLogs = {
            laser: '[MODE] Режим ЛАЗЕР ($32=1)',
            mill: '[MODE] Режим ФРЕЗЕР ($32=0)',
            foam: '[MODE] Режим ПЕНОРЕЗ (локальный режим панели, память $32 контроллера не изменяется)',
            printer: '[MODE] Режим 3D-ПРИНТЕР (визуализация слоёв и прозрачности невыполненной траектории)'
        };


        this.appendLog(modeLogs[newMode], newMode === 'foam' ? '#ff6600' : '#b26ad6');
    }

    applyUiTheme(theme = null) {
        const selected = theme || localStorage.getItem('cnc_ui_theme') || 'default';
        const validThemes = ['default', 'orange', 'blue'];
        const finalTheme = validThemes.includes(selected) ? selected : 'default';

        const root = this.parent?.querySelector('.cnc-root') || this.parent;
        if (root) {
            if (finalTheme === 'default') {
                root.removeAttribute('data-theme');
            } else {
                root.setAttribute('data-theme', finalTheme);
            }
        }

        // Также красим внешнюю рамку #FrameCNC_Control, если она есть в основном макете
        if (this.parent?.id === 'FrameCNC_Control') {
            const frameColors = {
                default: 'var(--color-green)',
                orange: '#ff6600',
                blue: '#24C7ED'
            };
            this.parent.style.borderColor = frameColors[finalTheme];
        }
    }


    async init() {
        try {
            const templateUrl = new URL(this.getTemplateFileName(), import.meta.url);
            const response = await fetch(templateUrl);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            this.parent.innerHTML = await response.text();
            this.applyUiTheme();

            this.ui = {};
            this.parent.querySelectorAll('[data-ref]').forEach(el => {
                this.ui[el.dataset.ref] = el;
            });

            this.initGcodeEditor();
            this.init3DViewer();
            this.initCenterSplitter()

            this.bindUI();

            if (this.mode === 'foam') {
                this.setSyncJog(this.axisCount < 4 ? true : Boolean(this._userSyncJog));
            }
            this.updateModeSwitcherUI();
            this.updateJogLayoutUI();
            this.updateLaserModeUI();
            this.applyAxisLayoutUI();
        } catch (err) {
            console.error(`CncController: Не удалось загрузить ${this.getTemplateFileName()}:`, err);
        }
    }

    initGcodeEditor() {
        const container = this.ui?.['ace-container'];
        if (!container) return;

        if (!window.ace) {
            setTimeout(() => this.initGcodeEditor(), 100);
            return;
        }

        if (this.aceResizeObserver) {
            this.aceResizeObserver.disconnect();
        }

        const savedFontSize = Number(localStorage.getItem('cnc_editor_font_size')) || 13;

        this.gcodeEditor = window.ace.edit(container);
        this.gcodeEditor.setTheme('ace/theme/github_dark');
//        this.gcodeEditor.session.setMode('ace/mode/txt');
        this.gcodeEditor.setOptions({
            showPrintMargin: false,
            fontSize: `${savedFontSize}px`,
            wrap: false
        });

        let statsTimer = null;
        this.gcodeEditor.session.on('change', () => {
            if (this.ui?.['gcode-lines']) {
                const count = this.gcodeEditor.session.getLength();
                this.ui['gcode-lines'].textContent = `${count} строк`;
            }
            this._syncLineSliderBounds();

            clearTimeout(statsTimer);
            statsTimer = setTimeout(() => {
                this.updateGcodeStatsUI();
            }, 1000);
        });

        this.gcodeEditor.selection.on('changeCursor', () => {
            const row = this.gcodeEditor.getCursorPosition()?.row ?? 0;
            this._syncLineSliderBounds(row);

            if (!this.isStreaming && !this._waitingMotionFinish && !this.isPausedWithJog) {
                this.viewer3d?.setProgressLine(row, true);
            }
        });


        this.updateGcodeStatsUI();

        this.aceResizeObserver = new ResizeObserver(() => {
            this.gcodeEditor?.resize();
        });
        this.aceResizeObserver.observe(container);
    }

    on(refName, eventName, handler) {
        const el = this.ui?.[refName];
        if (el) el.addEventListener(eventName, handler);
    }

    getAxisFeed(axis) {
        if (this.isEmergencyJog) {
            const emgInput = this.ui?.['emergency-feed'];
            const inputVal = Number(emgInput?.value);
            if (Number.isFinite(inputVal) && inputVal > 0) {
                return inputVal;
            }
            return this.emergencyFeed > 0 ? this.emergencyFeed : 200;
        }

        const perAxisInput = this.ui?.[`jog-feed-${axis.toLowerCase()}`];
        if (perAxisInput && Number(perAxisInput.value) > 0) {
            return Number(perAxisInput.value);
        }
        if (this.ui?.['jog-feed'] && Number(this.ui['jog-feed'].value) > 0) {
            return Number(this.ui['jog-feed'].value);
        }
        return (axis === 'Z' && this.mode !== 'foam') ? 500 : 1200;
    }

    getPairedAxis(axis) {
        // Горизонталь с горизонталью (X <-> A), вертикаль с вертикалью (Y <-> Z)
        const pairs = {X: 'A', A: 'X', Y: 'Z', Z: 'Y'};
        return pairs[axis] || null;
    }

    setAllJogSteps(stepValue) {
        this.parent.querySelectorAll('.cnc-step-row').forEach(row => {
            const axis = row.dataset.axis;
            if (!axis) return;

            this.jogSteps[axis] = stepValue;

            row.querySelectorAll('.cnc-step-btn').forEach(btn => {
                const btnStep = parseFloat(btn.dataset.step);
                btn.classList.toggle('active', btnStep === stepValue);
            });
        });
    }

    getFourthAxisLetter() {
        return (this.axisNames?.[3] || 'A').toUpperCase();
    }

    async openGcodeFile() {
        if (!this.gcodeEditor) {
            this.appendLog('[WARN] Редактор G-кода ещё не инициализирован.', '#f6be04');
            return;
        }

        const applyLoadedText = (fileName, text) => {
            this._currentGcodeFileName = fileName;
            this.gcodeEditor.session.setValue(text);
            this.gcodeEditor.clearSelection();
            this.gcodeEditor.moveCursorTo(0, 0);
            this.appendLog(`[FILE] Загружен: ${fileName} (${this.gcodeEditor.session.getLength()} строк)`, '#25fa70');

            if (this.isInectraFeedCompEnabled()) {
                this.compensateInectraFeedrate(true);
            }
        };

        const isElectron = /Electron/i.test(navigator.userAgent);

        if (!isElectron && 'showOpenFilePicker' in window) {
            try {
                const [fileHandle] = await window.showOpenFilePicker({
                    types: [{
                        description: 'Файлы G-кода',
                        accept: {
                            'text/plain': ['.nc', '.gcode', '.ngc', '.tap', '.txt', '.cnc']
                        }
                    }],
                    multiple: false
                });

                const file = await fileHandle.getFile();
                const text = await file.text();
                applyLoadedText(file.name, text);
                return;
            } catch (err) {
                if (err.name === 'AbortError') return;
            }
        }

        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.nc,.gcode,.ngc,.tap,.txt,.cnc,text/plain';

        input.onchange = async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;

            try {
                const text = await file.text();
                applyLoadedText(file.name, text);
            } catch (readErr) {
                this.appendLog(`[ERROR] Ошибка чтения файла: ${readErr.message}`, '#ff5555');
            }
        };

        input.click();
    }

    async saveGcodeFile() {
        if (!this.gcodeEditor) return;

        const content = this.gcodeEditor.session.getValue();
        const defaultName = this._currentGcodeFileName || `program_${this.mode}_${new Date().toLocaleString('sv-SE', {timeZone: 'Europe/Moscow'}).slice(0, 16)}.nc`;
        const isElectron = /Electron/i.test(navigator.userAgent);

        if (!isElectron && 'showSaveFilePicker' in window) {
            try {
                const fileHandle = await window.showSaveFilePicker({
                    suggestedName: defaultName,
                    types: [{
                        description: 'Файлы G-кода',
                        accept: {
                            'text/plain': ['.nc', '.gcode', '.ngc', '.tap', '.txt']
                        }
                    }]
                });

                const writable = await fileHandle.createWritable();
                await writable.write(content);
                await writable.close();

                this._currentGcodeFileName = fileHandle.name;
                this.appendLog(`[FILE] Сохранено: ${fileHandle.name}`, '#25fa70');
                return;
            } catch (err) {
                if (err.name === 'AbortError') return;
            }
        }

        try {
            const blob = new Blob([content], {type: 'text/plain;charset=utf-8'});
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = defaultName;
            a.click();
            URL.revokeObjectURL(url);

            this.appendLog(`[FILE] Сохранено: ${defaultName}`, '#25fa70');
        } catch (err) {
            this.appendLog(`[ERROR] Ошибка сохранения файла: ${err.message}`, '#ff5555');
        }
    }


    homeGcodeEditor() {
        if (!this.gcodeEditor) return;

        this.gcodeEditor.clearSelection();
        this.gcodeEditor.gotoLine(1, 0, false);
        this.gcodeEditor.scrollToLine(0, false, false, () => {});
        this.gcodeEditor.focus();
    }

    endGcodeEditor() {
        if (!this.gcodeEditor) return;

        const session = this.gcodeEditor.session;
        const lastRow = Math.max(0, session.getLength() - 1);
        const lastCol = session.getLine(lastRow)?.length ?? 0;

        this.gcodeEditor.clearSelection();
        this.gcodeEditor.gotoLine(lastRow + 1, lastCol, false);
        this.gcodeEditor.scrollToLine(lastRow, false, false, () => {});
        this.gcodeEditor.focus();
    }


    clearGcodeEditor() {
        if (!this.gcodeEditor) return;

        this._lastAxisBounds = null;
        this._lastDistanceStats = null;

        this.gcodeEditor.session.setValue('');
        this.clearEditorHighlights();
        this._currentGcodeFileName = null;
        this.updateProgressUI(0, 0);
        this.appendLog('[EDITOR] Редактор G-кода очищен.', '#f6be04');

        this._estimatedTotalSec = 0;
        if (this.ui?.['time-estimated']) this.ui['time-estimated'].textContent = '00:00';
        this.stopJobTimer(true);

    }

    updateProgressUI(acked, total) {
        if (!this.ui?.['progress']) return;
        const percent = total > 0 ? Math.min(100, Math.round((acked / total) * 100)) : 0;
        this.ui['progress'].textContent = `${acked} / ${total} строк (${percent}%)`;
    }

    // 2. Новый метод в классе CncController:
    swapGcodeAxes() {
        if (!this.gcodeEditor) {
            this.appendLog('[WARN] Редактор G-кода не инициализирован.', '#f6be04');
            return;
        }

        let rules = [];
        try {
            rules = JSON.parse(localStorage.getItem('cnc_axis_swap_rules')) || [];
        } catch {
            rules = [];
        }

        const activeRules = rules.filter(r => r.enabled && r.from && r.to && r.from !== r.to);
        if (activeRules.length === 0) {
            this.appendLog('[WARN] Нет активных пар для замены осей (проверьте «Настройки» -> «Парная замена осей»).', '#f6be04');
            return;
        }

        // Строим двунаправленную карту замен: X <-> Y, U <-> A
        const swapMap = {};
        const pairLabels = [];
        for (const {from, to} of activeRules) {
            const a = from.toUpperCase();
            const b = to.toUpperCase();
            swapMap[a] = b;
            swapMap[b] = a;
            pairLabels.push(`${a}↔${b}`);
        }

        const targetLetters = Object.keys(swapMap);
        if (targetLetters.length === 0) return;

        // Регулярное выражение:
        // Группа 1: комментарии (...) или ;... (оставляем без изменений)
        // Группа 2: буква оси перед числом (например, X10, U-5.4, Y.5)
        const tokenRegex = new RegExp(
            `(\\(.*?\\)|;.*$)|\\b([${targetLetters.join('')}])(?=[+-]?(?:\\d+\\.?\\d*|\\.\\d+))`,
            'gim'
        );

        const rawText = this.gcodeEditor.getValue();
        let replacementsCount = 0;

        const swappedText = rawText.replace(tokenRegex, (match, comment, axisLetter) => {
            if (comment) return comment;
            const upperAxis = axisLetter.toUpperCase();
            const replacement = swapMap[upperAxis];
            if (replacement && replacement !== upperAxis) {
                replacementsCount++;
                return replacement;
            }
            return match;
        });

        if (replacementsCount === 0) {
            this.appendLog(`[SWAP] Совпадений по правилам (${pairLabels.join(', ')}) в программе не найдено.`, '#f6be04');
            return;
        }

        // Сохраняем позицию курсора и обновляем содержимое редактора (с поддержкой Ctrl+Z)
        const cursorPos = this.gcodeEditor.getCursorPosition();
        this.gcodeEditor.session.setValue(swappedText);
        this.gcodeEditor.moveCursorToPosition(cursorPos);
        this.gcodeEditor.clearSelection();

        this.appendLog(
            `[SWAP] Выполнена замена (${pairLabels.join(', ')}): изменено координат — ${replacementsCount}.`,
            '#25fa70'
        );
    }


    bindUI() {
        this.on('btn-connect', 'click', () => this.connect());
        this.on('btn-disconnect', 'click', () => this.disconnect());
        this.on('btn-unlock', 'click', () => this.sendLine('$X'));
        this.on('btn-home', 'click', () => this.sendLine('$H'));
        this.on('btn-reset', 'click', async () => {
            await this.sendRealtimeByte(0x18)
            this.clearEditorHighlights()
            this.updateProgressUI(0, 0)
        });
        this.on('btn-settings', 'click', () => this.openConfigPanel());
        this.on('btn-gcode-swap', 'click', () => this.swapGcodeAxes());


        // Добавляем кнопку компенсации подачи F рядом с кнопкой SWAP, если её ещё нет в HTML
        /*
                const swapBtn = this.ui?.['btn-gcode-swap'];

                if (swapBtn && !this.ui?.['btn-gcode-fix-feed']) {
                    const fixFeedBtn = document.createElement('button');
                    fixFeedBtn.type = 'button';
                    fixFeedBtn.className = 'cnc-btn cnc-btn-blue';
                    fixFeedBtn.dataset.ref = 'btn-gcode-fix-feed';
                    fixFeedBtn.textContent = 'F-4D';
                    fixFeedBtn.title = 'Пересчитать подачу F для 4-осевой пенорезки Inectra (компенсация 4D-вектора)';
                    swapBtn.after(fixFeedBtn);
                    this.ui['btn-gcode-fix-feed'] = fixFeedBtn;
                }
        */

        this.on('btn-gcode-fix-feed', 'click', () => this.compensateInectraFeedrate());
        this.on('btn-gcode-fix-feed-undo', 'click', () => this.resetInectraFeedrate());


        this.updateFeedCompButtonUI();


        // Переключатель 3 режимов: Лазер / Фрезер / Пенорез
        this.on('btn-mode-laser', 'click', () => this.setMode('laser'));
        this.on('btn-mode-mill', 'click', () => this.setMode('mill'));

        // Пенорез R (обычный: X- слева, X+ справа)
        this.on('btn-mode-foam', 'click', async () => {
            this.mirrorFoamX = false;
            await this.setMode('foam');
        });

        // Пенорез L (зеркальный: X+ слева, X- справа)
        this.on('btn-mode-foam-l', 'click', async () => {
            this.mirrorFoamX = true;
            await this.setMode('foam');
        });

        // Принтер 3D
        this.on('btn-mode-printer', 'click', () => this.setMode('printer'));


        // 2. Слайдер прозрачности невыполненной части траектории (до которой ещё не дошло сопло)
        // Нижняя панель слайдеров 3D-сцены: «Строка» (для всех режимов) и «Прозрачность» (для 3D-принтера)
        const threeStage = this.ui?.['three-container']?.parentElement;
        if (threeStage && !this.ui?.['viewer-sliders-box']) {
            const box = document.createElement('div');
            box.className = 'cnc-viewer-sliders-box';
            box.dataset.ref = 'viewer-sliders-box';

            const pct = Math.round(this.printerFutureOpacity * 100);
            const totalLines = Math.max(1, this.gcodeEditor?.session?.getLength?.() || 1);
            const curLine = (this.gcodeEditor?.getCursorPosition?.()?.row ?? 0) + 1;

            box.innerHTML = `
                <div class="cnc-printer-opacity-bar" data-ref="gcode-line-bar" style="display: flex;">
                    <span>Строка:</span>
                    <input type="range" min="1" max="${totalLines}" step="1" value="${curLine}" data-ref="rng-gcode-line">
                    <b data-ref="lbl-gcode-line">${curLine} / ${totalLines}</b>
                </div>
                <div class="cnc-printer-opacity-bar" data-ref="printer-opacity-bar">
                    <span>Прозрачность:</span>
                    <input type="range" min="0" max="100" step="1" value="${pct}" data-ref="rng-future-opacity">
                </div>
            `;

            threeStage.append(box);
            this.ui['viewer-sliders-box'] = box;
            this.ui['gcode-line-bar'] = box.querySelector('[data-ref="gcode-line-bar"]');
            this.ui['rng-gcode-line'] = box.querySelector('[data-ref="rng-gcode-line"]');
            this.ui['lbl-gcode-line'] = box.querySelector('[data-ref="lbl-gcode-line"]');
            this.ui['printer-opacity-bar'] = box.querySelector('[data-ref="printer-opacity-bar"]');
            this.ui['rng-future-opacity'] = box.querySelector('[data-ref="rng-future-opacity"]');
        }

        this.on('rng-gcode-line', 'input', (e) => {
            if (!this.gcodeEditor || this.isStreaming || this._waitingMotionFinish) return;
            const lineNum = Math.max(1, Number(e.target.value) || 1);
            this.gcodeEditor.clearSelection();
            this.gcodeEditor.gotoLine(lineNum, 0, false);
            this.gcodeEditor.scrollToLine(lineNum - 1, true, false, () => {});
        });

        this.on('rng-future-opacity', 'input', (e) => {
            const pct = Number(e.target.value);
            this.setPrinterFutureOpacity(pct / 100);
        });


        // Обратная совместимость со старой кнопкой переключения Лазер/Фрезер, если осталась в разметке
        this.on('btn-laser-frezer', 'click', async () => {
            const nextMode = this.mode === 'laser' ? 'mill' : 'laser';
            await this.setMode(nextMode);
        });

        // Работа с файлами G-кода в Ace Editor
        this.on('btn-gcode-open', 'click', () => this.openGcodeFile());
        this.on('btn-gcode-save', 'click', () => this.saveGcodeFile());
        this.on('btn-gcode-clear', 'click', () => this.clearGcodeEditor());
        this.on('btn-gcode-home', 'click', () => this.homeGcodeEditor())
        this.on('btn-gcode-end', 'click', () => this.endGcodeEditor())


        // Привязка поля ввода аварийной скорости с валидацией
        this.on('emergency-feed', 'input', (e) => {
            const val = Number(e.target.value);
            if (Number.isFinite(val) && val > 0) {
                this.emergencyFeed = val;
            }
        });
        this.on('emergency-feed', 'blur', (e) => {
            const val = Number(e.target.value);
            if (!Number.isFinite(val) || val <= 0) {
                e.target.value = String(this.emergencyFeed || 200);
            }
        });

        this.on('btn-clear', 'click', () => {
            if (this.ui['log']) this.ui['log'].innerHTML = '';
        });

        // Обнуление всех рабочих координат (G10 L20 P1)
        this.on('btn-zero-all', 'click', () => {
            const fourth = this.getFourthAxisLetter();
            const cmd = (this.mode === 'foam' && this.axisCount >= 4)
                ? `G10 L20 P1 X0 Y0 Z0 ${fourth}0`
                : 'G10 L20 P1 X0 Y0 Z0';
            this.sendLine(cmd);
        });

        // Обнуление отдельной оси (X=0, Y=0, Z=0, A=0)
        this.parent.querySelectorAll('[data-zero]').forEach(btn => {
            btn.addEventListener('click', () => {
                const rawAxis = (btn.dataset.zero || '').toUpperCase();
                if (rawAxis === 'A' && this.axisCount < 4) return;

                const gcodeAxis = rawAxis === 'A' ? this.getFourthAxisLetter() : rawAxis;
                this.sendLine(`G10 L20 P1 ${gcodeAxis}0`);
            });
        });

        // Возврат в рабочий 0 по выбранной оси (=> 0)
        this.parent.querySelectorAll('[data-goto-zero]').forEach(btn => {
            btn.addEventListener('click', () => {
                const rawAxis = (btn.dataset.gotoZero || '').toUpperCase();
                if (rawAxis === 'A' && this.axisCount < 4) return;

                const gcodeAxis = rawAxis === 'A' ? this.getFourthAxisLetter() : rawAxis;
                this.sendLine(`G90 G0 ${gcodeAxis}0`);
            });
        });

        // Быстрые перемещения / выравнивание порталов
        this.on('btn-xy0', 'click', () => this.sendLine('G90 G0 X0 Y0'));
        this.on('btn-z0', 'click', () => this.sendLine('G90 G0 Z0'));
        this.on('btn-probe', 'click', () => this.sendLine('G91 G38.2 Z-30 F100'));
        this.on('btn-home-work_xa', 'click', () => {
            const fourth = this.getFourthAxisLetter();
            const cmd = (this.mode === 'foam' && this.axisCount >= 4)
                ? `G90 G0 X0 ${fourth}0`
                : 'G90 G0 X0';
            this.sendLine(cmd);
        });
        this.on('btn-home-work_yz', 'click', () => {
            const fourth = this.getFourthAxisLetter();
            const cmd = (this.mode === 'foam' && this.axisCount >= 4)
                ? `G90 G0 Y0 Z0`
                : 'G90 G0 Y0';
            this.sendLine(cmd);
        });


        this.on('btn-sync-portals', 'click', () => {
            if (this.axisCount < 4) return;
            const fourth = this.getFourthAxisLetter();
            this.sendLine(`G90 G1 X${this.wpos.x.toFixed(3)} ${fourth}${this.wpos.x.toFixed(3)} Y${this.wpos.y.toFixed(3)} Z${this.wpos.y.toFixed(3)} F${this.getAxisFeed('X')}`);
        });

        // Удержание двигателей Enable ($37=15 / $37=7 / $37=0)
        this.on('btn-enable-jog', 'click', () => {
            if (!this.isConnected) {
                this.appendLog('[WARN] Сначала подключите COM-порт станка.', '#f6be04');
                return;
            }

            this.enableJog = !this.enableJog;
            const targetVal = this.enableJog ? (this.axisCount >= 4 ? 15 : 7) : 0;

            this.ui['btn-enable-jog']?.classList.toggle('sync-active', this.enableJog);
            this.sendLine(`$37=${targetVal}`);
            this.machine?.updateFromRaw({37: targetVal});
        });

        // Синхронный JOG для пенореза (на 3-осевом контроллере или в режиме аварии переключение заблокировано)
        this.on('btn-sync-jog', 'click', () => {
            if (this.mode !== 'foam' || this.axisCount < 4 || this.isEmergencyJog) return;
            this._userSyncJog = !this.syncJog;
            this.setSyncJog(this._userSyncJog);
        });

        // Выбор шага отдельно для каждой оси (X, Y, Z, A) или синхронно для всех в пенорезе/аварии
        this.parent.querySelectorAll('.cnc-step-row').forEach(row => {
            const axis = row.dataset.axis;
            if (!axis) return;

            row.querySelectorAll('.cnc-step-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    if (axis === 'A' && this.axisCount < 4) return;

                    const step = parseFloat(btn.dataset.step);

                    if ((this.mode === 'foam' && this.syncJog) || this.isEmergencyJog) {
                        this.setAllJogSteps(step);
                    } else {
                        row.querySelectorAll('.cnc-step-btn').forEach(b => b.classList.remove('active'));
                        btn.classList.add('active');
                        this.jogSteps[axis] = step;
                    }
                });
            });
        });

        // Отправка JOG (поддержка форматов "X+", "Y-", "Z+", "A-")
        this.parent.querySelectorAll('[data-jog]').forEach(btn => {
            btn.addEventListener('click', () => {
                const rawDir = (btn.dataset.jog || '').replace(/\s+/g, '');
                const match = rawDir.match(/^([XYZA])([+-])$/i);
                if (!match) return;

                const uiAxis = match[1].toUpperCase();
                if (uiAxis === 'A' && this.axisCount < 4) return;

                const sign = match[2] === '-' ? -1 : 1;
                const signStr = sign < 0 ? '-' : '';
                const stepNum = Number(this.jogSteps[uiAxis] ?? 1);
                const stepStr = stepNum.toFixed(4);
                const feed = this.getAxisFeed(uiAxis);

                const realAxis = uiAxis === 'A' ? this.getFourthAxisLetter() : uiAxis;
                let movePart = `${realAxis}${signStr}${stepStr}`;

                // Определяем номер блока JOG (1 для XY, 2 для ZA/Z+A)
                const towerId = (uiAxis === 'X' || uiAxis === 'Y') ? 1 : 2;
                // Синхронное парное перемещение (X<->A, Y<->Z) работает ТОЛЬКО в режиме пенореза
                const isSync = (this.mode === 'foam' && (this.syncJog || this.isEmergencyJog) && this.axisCount >= 4);

                // Запоминаем целевые абсолютные координаты WPos
                const targetCoords = {...this.wpos};
                targetCoords[uiAxis.toLowerCase()] = Number((targetCoords[uiAxis.toLowerCase()] + sign * stepNum).toFixed(4));
                const activeAxes = [uiAxis];

                if (isSync) {
                    const paired = this.getPairedAxis(uiAxis);
                    if (paired) {
                        const pairedStepNum = Number(this.jogSteps[paired] ?? stepNum);
                        const pairedStepStr = pairedStepNum.toFixed(4);
                        const realPaired = paired === 'A' ? this.getFourthAxisLetter() : paired;
                        movePart += `${realPaired}${signStr}${pairedStepStr}`;

                        targetCoords[paired.toLowerCase()] = Number((targetCoords[paired.toLowerCase()] + sign * pairedStepNum).toFixed(4));
                        activeAxes.push(paired);
                    }
                }

                // Сохраняем цель для нужной стойки (или для обеих, если режим синхронный)
                const jobData = {coords: targetCoords, axes: activeAxes, feed, isSync};
                if (isSync) {
                    this._jogTargets[1] = jobData;
                    this._jogTargets[2] = jobData;
                } else {
                    this._jogTargets[towerId] = jobData;
                }
                this._jogWasCanceled = false;

                const jogCmd = `$J=G21G91${movePart}F${feed}`;
                this.appendLog(`> ${jogCmd}`, this.isEmergencyJog ? '#ff6600' : '#24C7ED');
                this.sendLine(jogCmd, true);
            });
        });

        // Остановка JOG (Jog Cancel 0x85)
        ['btn-jog-stop', 'btn-jog-stop-1', 'btn-jog-stop-2'].forEach(ref => {
            this.on(ref, 'click', async () => {
                this._jogWasCanceled = true;
                await this.sendRealtimeByte(0x85);
                this.appendLog('> [JOG STOP] Остановка перемещения (0x85)', '#f6be04');
            });
        });

        // Продолжение прерванного JOG (Resume)
        this.on('btn-jog-resume-1', 'click', () => this.resumeJog(1));
        this.on('btn-jog-resume-2', 'click', () => this.resumeJog(2));

        // Поток G-кода, пауза с отъездом, продолжение, авария
        this.on('btn-start', 'click', () => this.startGcodeStream());
        this.on('btn-hold', 'click', () => this.pauseGcodeWithJog());
        this.on('btn-resume', 'click', () => this.resumeGcodeAfterJog());
        this.on('btn-stop', 'click', () => this.emergencyStop());
        this.on('btn-cancel-job', 'click', () => this.cancelGcodeStream())


        // Включение / выключение лазера, накала струны или шпинделя
        const powerOnHandler = () => {
            const pct = this.mode === 'foam' ? this.wirePowerPercent : this.laserPowerPercent;
            const sVal = Math.round((pct / 100) * this.maxPowerS);
            this.sendLine(`M3 S${sVal}`);
        };
        const powerOffHandler = () => this.sendLine('M5');

        this.on('btn-m3', 'click', powerOnHandler);
        this.on('btn-wire-on', 'click', powerOnHandler);
        this.on('btn-m5', 'click', powerOffHandler);
        this.on('btn-wire-off', 'click', powerOffHandler);
        this.on('btn-laser-focus', 'click', () => {
            if (this.mode !== 'laser') return;
            const focusS = Math.max(1, Math.round(0.01 * this.maxPowerS));
            this.sendLine(`M3 S${focusS}`);
        });

        // Коррекция скорости подачи (Feed Override)
        this.on('rng-feed', 'change', (e) => {
            this.adjustOverride('feed', Number(e.target.value));
        });
        this.on('btn-feed-100', 'click', () => {
            this.sendRealtimeByte(0x90);
            if (this.ui['rng-feed']) this.ui['rng-feed'].value = 100;
            if (this.ui['lbl-feed']) this.ui['lbl-feed'].textContent = '100%';
        });

        // Коррекция мощности лазера / шпинделя / накала струны
        this.on('rng-spindle', 'change', (e) => {
            const val = Number(e.target.value);
            this.laserPowerPercent = val;
            if (this.ui['lbl-spindle']) this.ui['lbl-spindle'].textContent = `${val}%`;
            this.adjustOverride('spindle', val);
        });
        this.on('btn-spindle-100', 'click', () => {
            this.sendRealtimeByte(0x99);
            if (this.ui['rng-spindle']) this.ui['rng-spindle'].value = 100;
            if (this.ui['lbl-spindle']) this.ui['lbl-spindle'].textContent = '100%';
        });
        this.on('rng-wire', 'input', (e) => {
            this.wirePowerPercent = Number(e.target.value);
            if (this.ui['lbl-wire']) this.ui['lbl-wire'].textContent = `${this.wirePowerPercent}%`;
        });
        this.on('btn-wire-set', 'click', () => {
            const sVal = Math.round((this.wirePowerPercent / 100) * this.maxPowerS);
            this.sendLine(`M3 S${sVal}`);
        });

        // Консоль MDI
        const sendMdi = async () => {
            const input = this.ui['mdi-input'];
            if (!input) return;
            const cmd = input.value.trim();
            if (!cmd) return;

            // Если введён hex-байт реального времени (например, 0x90 или 0x18)
            if (/^0x[0-9a-f]{2}$/i.test(cmd)) {
                const byteVal = parseInt(cmd, 16);
                await this.sendRealtimeByte(byteVal);
                this.appendLog(`> [RT-BYTE] ${cmd.toUpperCase()}`, '#24C7ED');
            } else {
                this.sendLine(cmd);
            }

            input.value = '';
        };


        this.on('btn-send', 'click', sendMdi);
        this.on('mdi-input', 'keydown', async (e) => {
            if (e.key === 'Enter') await sendMdi();
        });
    }

    readMachineConfig(silent = true) {
        return new Promise((resolve) => {
            this._tempConfig = {};
            this._readingConfig = true;
            this._silentConfig = silent;

            const applyConfigToUI = () => {
                if (this.machine.spindle.maxRpm > 0) {
                    this.maxPowerS = this.machine.spindle.maxRpm;
                }

                // Если панель не в режиме пенореза — синхронизируем отображение режима с $32 платы
                if (!this.isRememberViewModeEnabled() && this.mode !== 'foam' && Object.hasOwn(this.machine.raw, 32)) {
                    this.mode = this.machine.spindle.laserMode ? 'laser' : 'mill';
                }

                this.updateModeSwitcherUI();
                this.updateJogLayoutUI();
                this.updateEnableJogUI();
                this.updateLaserModeUI();
                this.updateHomingUI();
                this.updateGcodeStatsUI();
            };

            const timeout = setTimeout(() => {
                if (this._readingConfig) {
                    this._readingConfig = false;
                    this.machine.updateFromRaw(this._tempConfig);
                    applyConfigToUI();
                    resolve(this.machine);
                }
            }, 2500);

            this._onConfigReady = () => {
                clearTimeout(timeout);
                this._readingConfig = false;
                this.machine.updateFromRaw(this._tempConfig);
                applyConfigToUI();

                this.appendLog(
                    `[CONFIG] Параметров: ${Object.keys(this.machine.raw).length} | Поле: ${this.machine.maxTravel.x}×${this.machine.maxTravel.y}×${this.machine.maxTravel.z} | $30=${this.maxPowerS}`,
                    '#02f6ca'
                );
                resolve(this.machine);
            };

            this.sendLine('$$', silent);
        });
    }

    async connect(customBaudRate = null) {
        if (!('serial' in navigator)) {
            this.appendLog('[ERROR] Браузер не поддерживает Web Serial API (нужен Chrome/Edge).', '#ff5555');
            return;
        }

        try {
            const baudRate = Number(customBaudRate) || Number(this.ui?.['baudrate']?.value) || 115200;
            this.port = await navigator.serial.requestPort();
            await this.port.open({baudRate});



// Обязательно для STM32 VCP (Inectra) и Arduino — включаем линии DTR/RTS
            await this.port.setSignals({
                dataTerminalReady: true,
                requestToSend: true
            }).catch(() => {});


            // Отслеживаем физическое отключение кабеля или выключение питания контроллера
            this.port.addEventListener('disconnect', () => {
                if (this.isConnected) {
                    this.appendLog('[WARN] COM-порт отключён физически.', '#f6be04');
                    this.disconnect();
                }
            }, {once: true});

            this.writer = this.port.writable.getWriter();
            this.isConnected = true;
            this.readLoopActive = true;

            this.updateConnectionUI(true);
            this.appendLog(`[SYSTEM] COM-порт подключён (${baudRate} baud, режим панели: ${this.mode})`, '#25fa70');

            this._readLoopPromise = this.readLoop();

            setTimeout(async () => {
                if (!this.isConnected) return;

                // 1. Считываем информацию о прошивке ($I), параметры EEPROM ($$) и габариты G59 ($#)
                await this.readBuildInfo(true);
                await this.readMachineConfig(true);
                await this.readFoamDimensionsFromG59();

                // 2. Дополнительная проверка по параметру $103 (если $I не выдал количество осей)
                const rawCfg = this.machine?.raw || {};
                if (Object.hasOwn(rawCfg, 103) && this.axisCount < 4) {
                    this.axisCount = 4;
                    if (!this._hasExplicitAxes) {
                        this.axisNames = ['X', 'Y', 'Z', 'A'];
                    }
                }

                // 3. Если осей >= 4, но буква 4-й оси не указана явно в $I — определяем зондом G91 G0 <Буква>0
                if (this.axisCount >= 4) {
                    await this.detectFourthAxisLetter();
                }

                // 4. Проверка поддержки спаренных осей (Y1/Y2, X1/X2)
                const hasGangedParams =
                    Object.hasOwn(rawCfg, 200) ||
                    Object.hasOwn(rawCfg, 201) ||
                    Object.hasOwn(rawCfg, 202);

                if (hasGangedParams) {
                    this.hasGangedAxes = true;
                }

                this.appendLog(
                    `[INFO] Осей: ${this.axisCount} (${this.axisNames.join('')}) | Буфер: ${this.plannerBlocks} кадров / ${this.rxBufferSize + 1} байт`,
                    '#02f6ca'
                );

                // 5. Настройка режима пенореза / лазера / фрезера
                if (this.mode === 'foam') {
                    if (this.axisCount < 4) {
                        this.setSyncJog(true);
                        this.appendLog(
                            '[SYSTEM] Пенорез (3 оси XYZ) — включён синхронный JOG, 4-я ось заблокирована.',
                            '#02f6ca'
                        );
                    } else {
                        this.setSyncJog(Boolean(this._userSyncJog));
                        this.appendLog(
                            `[SYSTEM] Пенорез (${this.axisCount} оси ${this.axisNames.join('')}) — управление стойками.`,
                            '#02f6ca'
                        );
                    }
                } else {
                    const isLaser = this.machine?.spindle?.laserMode;
                    this.appendLog(
                        `[SYSTEM] Режим ${isLaser ? 'Лазера ($32=1)' : 'Фрезера ($32=0)'} | Осей: ${this.axisCount} (${this.axisNames.join('')}).`,
                        '#02f6ca'
                    );
                }

                // 6. Применяем блокировки элементов 4-й оси и обновляем раскладку JOG
                this.updateModeSwitcherUI();
                this.updateJogLayoutUI();
                this.updateLaserModeUI();
                this.applyAxisLayoutUI();

                // 7. Автоматический сброс рабочих координат (WPos) в нули при подключении
                const fourth = this.getFourthAxisLetter();
                const zeroCmd = this.axisCount >= 4
                    ? `G10 L20 P1 X0 Y0 Z0 ${fourth}0`
                    : 'G10 L20 P1 X0 Y0 Z0';
                await this.sendLine(zeroCmd);



                // 8. Запускаем регулярный опрос координат '?'                clearInterval(this.statusTimer);
                this.statusTimer = setInterval(() => {
                    if (this.isConnected) this.sendRealtimeChar('?');
                }, 150);
            }, 300);

        } catch (err) {
            if (err.name !== 'NotFoundError') {
                this.appendLog(`[ERROR] Ошибка подключения: ${err.message}`, '#ff5555');
            }
        }
    }

    updateModeSwitcherUI() {
        const states = {
            'btn-mode-laser': this.mode === 'laser',
            'btn-mode-mill': this.mode === 'mill',
            'btn-mode-foam': this.mode === 'foam' && !this.mirrorFoamX,
            'btn-mode-foam-l': this.mode === 'foam' && this.mirrorFoamX,
            'btn-mode-printer': this.mode === 'printer'
        };

        Object.entries(states).forEach(([ref, active]) => {
            const btn = this.ui?.[ref];
            if (!btn) return;
            btn.classList.toggle('is-mode-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

    updateJogLayoutUI() {
        const isFoam = this.mode === 'foam';
        const isMirrored = isFoam && this.mirrorFoamX;

        const isLaser = this.mode === 'laser';
        const fourth = this.getFourthAxisLetter();
        const label4 = this.axisCount < 4 ? 'A' : fourth;


        if (this.ui?.['btn-foam-mirror']) {
            this.ui['btn-foam-mirror'].style.display = isFoam ? '' : 'none';
            this.ui['btn-foam-mirror'].classList.toggle('sync-active', isMirrored);
            this.ui['btn-foam-mirror'].textContent = isMirrored ? 'Вид: Сзади (X+ ↔ X-)' : 'Вид: Спереди (X- ↔ X+)';
        }

        this.ui?.['crosses-wrapper']?.classList.toggle('foam-mirror-x', isMirrored);


        // 1. Кнопка синхронного JOG отображается только в режиме пенореза
        if (this.ui?.['btn-sync-jog']) {
            this.ui['btn-sync-jog'].style.display = isFoam ? '' : 'none';
        }

        // 2. Блоки быстрых перемещений (для лазера/фрезера и для пенореза разные)
        if (this.ui?.['cnc-quick-moves']) {
            this.ui['cnc-quick-moves'].style.display = isFoam ? 'none' : '';
        }
        if (this.ui?.['foam-quick-moves']) {
            this.ui['foam-quick-moves'].style.display = isFoam ? '' : 'none';
        }

        // 3. Заголовки крестовин JOG
        if (this.ui?.['jog-title-1']) {
            this.ui['jog-title-1'].textContent = isFoam ? 'Стойка 1 (XY)' : 'Стол / Портал (XY)';
        }
        if (this.ui?.['jog-title-2']) {
            this.ui['jog-title-2'].textContent = isFoam ? `Стойка 2 (Z${label4})` : `Шпиндель Z / Ось ${label4}`;
        }

        // 4. Кнопки включения накала/шпинделя/лазера и слайдеры мощности
        if (this.ui?.['btn-m3']) {
            this.ui['btn-m3'].textContent = isFoam ? 'Накал Вкл (M3)' : 'Вкл M3';
        }
        if (this.ui?.['btn-m5']) {
            this.ui['btn-m5'].textContent = isFoam ? 'Накал Выкл (M5)' : 'Выкл M5';
        }
        if (this.ui?.['btn-laser-focus']) {
            this.ui['btn-laser-focus'].style.display = isFoam ? 'none' : '';
            this.ui['btn-laser-focus'].disabled = !isLaser;
        }
        if (this.ui?.['spindle-override-row']) {
            this.ui['spindle-override-row'].style.display = isFoam ? 'none' : '';
        }
        if (this.ui?.['wire-controls-box']) {
            this.ui['wire-controls-box'].style.display = isFoam ? '' : 'none';
        }

        // 5. Подсказка аварийной подачи
        if (this.ui?.['emergency-feed']) {
            this.ui['emergency-feed'].title = isFoam
                ? 'Скорость безопасного отвода струны от пенопласта (мм/мин)'
                : 'Скорость безопасного отвода инструмента / лазера (мм/мин)';
        }

        this.applyFoamMirrorLayout()

        const isPrinter = this.mode === 'printer';
        if (this.ui?.['printer-opacity-bar']) {
            this.ui['printer-opacity-bar'].style.display = isPrinter ? 'flex' : 'none';
        }
        this.viewer3d?.setFutureOpacity(isPrinter ? this.printerFutureOpacity : 1.0);


    }

    applyFoamMirrorLayout() {
        const isMirrored = this.mode === 'foam' && this.mirrorFoamX;

        const arrangeRow = (negSelector, stopSelector, posSelector) => {
            const negBtn = this.parent.querySelector(negSelector);
            const stopBtn = this.parent.querySelector(stopSelector);
            const posBtn = this.parent.querySelector(posSelector);
            if (!negBtn || !stopBtn || !posBtn || negBtn.parentElement !== stopBtn.parentElement) return;

            const row = stopBtn.parentElement;
            if (isMirrored) {
                // Порядок: [X+] [STOP] [X-]
                row.insertBefore(posBtn, stopBtn);
                stopBtn.after(negBtn);
            } else {
                // Порядок: [X-] [STOP] [X+]
                row.insertBefore(negBtn, stopBtn);
                stopBtn.after(posBtn);
            }
        };

        arrangeRow('[data-jog="X+"]', '[data-ref="btn-jog-stop-1"]', '[data-jog="X-"]');
        arrangeRow('[data-jog="A+"]', '[data-ref="btn-jog-stop-2"]', '[data-jog="A-"]');
    }


    applyAxisLayoutUI() {
        if (!this.parent) return;

        const is3Axis = this.axisCount < 4;
        const isFoam = this.mode === 'foam';
        const fourthAxis = this.getFourthAxisLetter();
        const label4 = is3Axis ? 'A' : fourthAxis;

        // 1. Блокируем отключение синхронного режима на 3-осевом контроллере (в режиме пенореза)
        const btnSync = this.ui?.['btn-sync-jog'];
        if (btnSync) {
            if (!isFoam) {
                btnSync.disabled = true;
            } else if (is3Axis) {
                this.setSyncJog(true);
                btnSync.disabled = true;
                btnSync.title = 'На 3-осевом контроллере доступен только синхронный режим (XYZ)';
                btnSync.textContent = 'Синхронно (XYZ — 3 оси)';
            } else {
                btnSync.disabled = false;
                btnSync.title = 'Синхронное перемещение парных осей X↔A и Y↔Z';
                btnSync.textContent = `Синхронно (XY + Z${label4})`;
            }
        }

        // 2. Деактивируем кнопки 4-й оси (JOG, обнуление, возврат в ноль) на 3-осевом контроллере
        this.parent.querySelectorAll('[data-jog^="A"], [data-zero="A"], [data-goto-zero="A"]').forEach(el => {
            el.disabled = is3Axis;
        });

        // 3. Деактивируем строку выбора шага и подачи для 4-й оси
        const stepRow4 = this.parent.querySelector('.cnc-step-row[data-axis="A"]');
        if (stepRow4) {
            stepRow4.classList.toggle('is-disabled', is3Axis);
            stepRow4.querySelectorAll('button, input').forEach(el => {
                el.disabled = is3Axis;
            });
        }

        // 4. Приглушаем ячейки 4-й оси в таблице координат (DRO) на 3-осевом контроллере
        const wposA = this.ui?.['wpos-a'];
        if (wposA) {
            wposA.classList.toggle('is-disabled', is3Axis);
        }
        const mposA = this.ui?.['mpos-a'];
        if (mposA) {
            mposA.classList.toggle('is-disabled', is3Axis);
        }
        this.parent.querySelectorAll('.axis-a').forEach(el => {
            el.classList.toggle('is-disabled', is3Axis);
        });

        // 5. Кнопка выравнивания порталов и возврата в рабочий 0
        if (this.ui?.['btn-sync-portals']) {
            this.ui['btn-sync-portals'].disabled = is3Axis;
            this.ui['btn-sync-portals'].textContent = `XY = Z${label4}`;
        }

        if (this.ui?.['btn-home-work']) {
            this.ui['btn-home-work'].textContent = is3Axis
                ? 'G0 X0 Y0 Z0'
                : `G0 X0 Y0 Z0 ${label4}0`;
        }

        // 6. Меняем букву 4-й оси на элементах управления (если она отличается от A)
        this.parent.querySelectorAll('.axis-a, .cnc-step-row[data-axis="A"] .cnc-step-axis').forEach(el => {
            el.textContent = label4;
        });
        this.parent.querySelectorAll('[data-jog="A+"]').forEach(el => el.textContent = `${label4}+`);
        this.parent.querySelectorAll('[data-jog="A-"]').forEach(el => el.textContent = `${label4}-`);
        this.parent.querySelectorAll('[data-zero="A"]').forEach(el => el.textContent = `${label4}=0`);
        this.parent.querySelectorAll('.foam-cross-title').forEach(el => {
            if (/Z[ABCUVW]/i.test(el.textContent)) {
                el.textContent = el.textContent.replace(/Z[ABCUVW]/i, `Z${label4}`);
            } else if (/Ось [ABCUVW]/i.test(el.textContent)) {
                el.textContent = el.textContent.replace(/Ось [ABCUVW]/i, `Ось ${label4}`);
            }
        });
    }

    async disconnect() {
        if (!this.isConnected && !this.port) return;

        this.isConnected = false;
        this.readLoopActive = false;
        this.resetStreamState();
        this.exitEmergencyJogMode();
        clearInterval(this.statusTimer);
        this.statusTimer = null;

        try {
            if (this.reader) {
                await this.reader.cancel().catch(() => {
                });
            }
            if (this._readLoopPromise) {
                await this._readLoopPromise.catch(() => {
                });
                this._readLoopPromise = null;
            }
        } catch {
            // Игнорируем ошибки при отмене чтения отключённого порта
        }

        try {
            if (this.writer) {
                await this.writer.close().catch(() => {
                });
                this.writer.releaseLock();
                this.writer = null;
            }
        } catch {
            this.writer = null;
        }

        try {
            if (this.port) {
                await this.port.close().catch(() => {
                });
                this.port = null;
            }
        } catch {
            this.port = null;
        }

        this.axisCount = 4;
        this.axisNames = ['X', 'Y', 'Z', 'A'];
        this._hasExplicitAxes = false;
        this.rxBufferSize = 127;
        this.plannerBlocks = 15;

        this.setBadgeState('OFFLINE');
        this.updateConnectionUI(false);
        this.updateJogLayoutUI();
        this.applyAxisLayoutUI();
        this.appendLog('[SYSTEM] COM-порт отключён', '#f6be04');
    }

    async readLoop() {
        const decoder = new TextDecoder();
        let buffer = '';

        while (this.port?.readable && this.readLoopActive) {
            try {
                this.reader = this.port.readable.getReader();
            } catch {
                break;
            }

            try {
                while (this.readLoopActive) {
                    const {value, done} = await this.reader.read();
                    if (done) break;
                    if (value) {
                        buffer += decoder.decode(value, {stream: true});
                        const lines = buffer.split(/\r?\n/);
                        buffer = lines.pop() ?? '';

                        for (const line of lines) {
                            const trimmed = line.trim();
                            if (trimmed) this.handleControllerMessage(trimmed);
                        }
                    }
                }
            } catch (err) {
                if (this.readLoopActive) {
                    this.appendLog(`[ERROR] Потеря связи: ${err.message}`, '#ff5555');
                }
            } finally {
                try {
                    this.reader?.releaseLock();
                } catch {
                    // Замок уже мог быть снят при потере устройства
                }
                this.reader = null;
            }
        }
    }

    handleControllerMessage(msg) {
        if (msg.startsWith('<') && msg.endsWith('>')) {
            this.parseStatusReport(msg.slice(1, -1));
            return;
        }

        if (this.parseBuildInfo(msg)) {
            if (!this._readingBuildInfo || !this._silentBuildInfo) {
                this.appendLog(`< ${msg}`, '#24C7ED');
            }
            return;
        }

        if (msg.startsWith('[G59:') && msg.endsWith(']')) {
            const coords = msg.slice(5, -1).split(',').map(Number);
            if (this._onG59Ready) {
                this._onG59Ready(coords);
            } else {
                // Если команда $# отправлена вручную из MDI — показываем строку и расшифровку в консоли
                this.appendLog(`< ${msg}`, '#24C7ED');
                const [w, l, h] = coords;
                if (Number.isFinite(w) || Number.isFinite(l) || Number.isFinite(h)) {
                    this.appendLog(
                        `[G59] Габариты пенореза: Ширина(X)=${w || 0} | Длина(Y)=${l || 0} | Высота(Z)=${h || 0} мм`,
                        '#02f6ca'
                    );
                }
            }
            return;
        }

        // Остальные ответы контроллера в квадратных скобках ([G54:...], [G28:...], [PRB:...], [MSG:...])
        if (msg.startsWith('[')) {
            if (this._onG59Ready && /^\[(G5[4-8]|G28|G30|G92|TLO|PRB):/i.test(msg)) {
                return; // Скрываем при фоновом чтении при подключении
            }
            this.appendLog(`< ${msg}`, '#9aa5b1');
            return;
        }


        if (msg.startsWith('$')) {
            const match = msg.match(/^\$(\d+)=([+-]?\d+(?:\.\d+)?)/);
            if (match) {
                const paramId = Number(match[1]);
                const paramVal = Number(match[2]);

                if (this._readingConfig) {
                    this._tempConfig[paramId] = paramVal;
                } else {
                    this.machine?.updateFromRaw({[paramId]: paramVal});
                    if (paramId === 37) {
                        this.updateEnableJogUI();
                    } else if (paramId === 32) {
                        if (this.mode !== 'foam') {
                            this.mode = paramVal === 1 ? 'laser' : 'mill';
                            this.updateModeSwitcherUI();
                            this.updateJogLayoutUI();
                        }
                        this.updateLaserModeUI();
                    } else if (paramId === 22) {
                        this.updateHomingUI();
                    }
                }

                if (!this._readingConfig || !this._silentConfig) {
                    this.appendLog(`< ${msg}`, '#24C7ED');
                }
                return;
            }
        }

        if (msg === 'ok') {
            if (this._readingBuildInfo) {
                this._onBuildInfoReady?.();
                return;
            }

            if (this._probeAxisResolve) {
                this._probeAxisResolve(true);
                return;
            }

            if (this._readingConfig) {
                this._onConfigReady?.();
                return;
            }

            if (this.isStreaming) {
                const finishedItem = this.inFlightItems.shift();
                const freedBytes = finishedItem?.bytes || 0;
                this.bytesInFlight = Math.max(0, this.bytesInFlight - freedBytes);
                this.ackedLines++;

                if (finishedItem && finishedItem.rowIndex > this._ackedMaxRowIndex) {
                    this._ackedMaxRowIndex = finishedItem.rowIndex;
                }

                this.updateProgressUI(this.ackedLines, this.totalLines);

                if (this.gcodeQueue.length === 0 && this.inFlightItems.length === 0) {
                    this.isStreaming = false;
                    this._fillingBuffer = false;
                    this._waitingMotionFinish = true;
                    this.appendLog('[STREAM] Все кадры переданы. Ожидание завершения движения...', '#24C7ED');
                } else {
                    this.fillGcodeBuffer();
                }
            } else {
                this.appendLog(`< ${msg}`, '#25fa70');
            }
            return;
        }

        if (msg.startsWith('error:') || msg.startsWith('ALARM:')) {
            if (this._readingBuildInfo) {
                this._readingBuildInfo = false;
                this._onBuildInfoReady = null;
            }
            if (this._readingConfig) {
                this._readingConfig = false;
                this._onConfigReady = null;
            }
            if (this._probeAxisResolve) {
                this._probeAxisResolve(false);
                return;
            }

            if (msg.startsWith('ALARM:')) {
                this.setBadgeState(msg);
                this.resetStreamState();
                this.appendLog(`< ${msg}`, '#ff5555');
            } else {
                if (this.isStreaming) {
                    this.resetStreamState();
                }
                const errCode = Number(msg.split(':')?.[1]?.trim());
                const errDesc = GRBL_ERROR_DESCRIPTIONS[errCode];
                const details = errDesc ? ` — ${errDesc}` : '';
                this.appendLog(`< ${msg}${details}`, '#ff5555');
            }
            return;
        }
    }

    parseStatusReport(raw) {
        const parts = raw.split('|');
        const stateTokens = parts[0].split(':');
        const baseState = stateTokens[0];
        this.rawSubState = stateTokens[1] || '';
        this._lastStatusAt = Date.now();
        this.setBadgeState(baseState);

        let hasWPos = false;

        for (let i = 1; i < parts.length; i++) {
            const [key, val] = parts[i].split(':');
            if (!val) continue;

            if (key === 'MPos') {
                const [x, y, z, a] = val.split(',').map(Number);
                this.mpos = {x: x || 0, y: y || 0, z: z || 0, a: a || 0};
            } else if (key === 'WPos') {
                const [x, y, z, a] = val.split(',').map(Number);
                this.wpos = {x: x || 0, y: y || 0, z: z || 0, a: a || 0};
                hasWPos = true;
            } else if (key === 'WCO') {
                const [x, y, z, a] = val.split(',').map(Number);
                this.wco = {x: x || 0, y: y || 0, z: z || 0, a: a || 0};
            } else if (key === 'Ov') {
                const [f, r, s] = val.split(',').map(Number);
                this.overrides = {feed: f || 100, rapid: r || 100, spindle: s || 100};
                if (this.ui['lbl-feed']) this.ui['lbl-feed'].textContent = `${this.overrides.feed}%`;
                if (this.ui['lbl-spindle'] && this.mode !== 'foam') {
                    this.ui['lbl-spindle'].textContent = `${this.overrides.spindle}%`;
                }
            }
        }

        if (!hasWPos) {
            this.wpos = {
                x: this.mpos.x - this.wco.x,
                y: this.mpos.y - this.wco.y,
                z: this.mpos.z - this.wco.z,
                a: this.mpos.a - this.wco.a,
            };
        }

        this.updateDroUI();
    }

    sendLine(cmd, silent = false) {
        if (!this.isConnected || !this.writer) return Promise.resolve();
        const encoder = new TextEncoder();
        return this.writer.write(encoder.encode(cmd + '\n'))
            .then(() => {
                if (!silent) this.appendLog(`> ${cmd}`, '#FFFFFF');
            })
            .catch((err) => {
                this.appendLog(`[ERROR] Ошибка отправки: ${err.message}`, '#ff5555');
            });
    }

    async sendRealtimeChar(char) {
        if (!this.isConnected || !this.writer) return;
        try {
            const encoder = new TextEncoder();
            await this.writer.write(encoder.encode(char));
        } catch {
            // Игнорируем ошибку записи при разрыве связи
        }
    }

    async sendRealtimeByte(byte) {
        if (!this.isConnected || !this.writer) return;
        try {
            await this.writer.write(new Uint8Array([byte]));
            if (byte === 0x18) {
                this.resetStreamState();
                if (this.isEmergencyJog) {
                    this.exitEmergencyJogMode();
                }
                this.appendLog('> [CTRL-X] SOFT RESET', '#ff6600');
            }
        } catch {
            // Игнорируем ошибку записи при разрыве связи
        }
    }

    async adjustOverride(type, targetVal) {
        const current = this.overrides[type];
        const diff = targetVal - current;
        const steps = Math.round(Math.abs(diff) / 10);
        const cmdByte = type === 'feed'
            ? (diff > 0 ? 0x91 : 0x92)
            : (diff > 0 ? 0x9A : 0x9B);

        for (let i = 0; i < steps; i++) {
            await this.sendRealtimeByte(cmdByte);
        }
    }

    async startGcodeStream() {
        if (!this.isConnected) {
            this.appendLog('[WARN] Сначала подключите COM-порт станка.', '#f6be04');
            return;
        }

        if (this.isEmergencyJog) {
            this.exitEmergencyJogMode();
        }

        const upperState = (this.state || '').toUpperCase();

        if (upperState.startsWith('ALARM')) {
            this.appendLog('[ERROR] Контроллер в состоянии ALARM! Сначала выполните $H (Home) или $X (Unlock).', '#ff5555');
            return;
        }

        if (this.isPausedWithJog) {
            await this.resumeGcodeAfterJog();
            return;
        }

        if (upperState.startsWith('HOLD') || upperState.startsWith('DOOR')) {
            this.resumeJobTimer();
            await this.sendRealtimeChar('~');
            return;
        }

        if (this.isStreaming) {
            this.appendLog('[WARN] Программа уже выполняется.', '#f6be04');
            return;
        }

        const rawGcode = this.gcodeEditor?.getValue?.()
            || window.editorFanera?.editor?.getValue?.()
            || '';

        const queueItems = [];
        rawGcode.split(/\r?\n/).forEach((rawLine, idx) => {
            const cleaned = rawLine.replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim();
            if (cleaned.length > 0) {
                queueItems.push({text: cleaned, rowIndex: idx});
            }
        });

        if (queueItems.length === 0) {
            this.appendLog('[WARN] Нет G-кода для выполнения в редакторе.', '#f6be04');
            return;
        }

        const audit = this.validateGcodeProgram(queueItems, this.preflightRules || {});

        if (!audit.valid) {
            for (const err of audit.errors) {
                this.appendLog(`[ERROR] Строка ${err.line}: ${err.message}`, '#ff5555');
            }
            const firstErr = audit.errors[0];
            this.appendLog(
                `[STOP] Запуск отменён из-за критических ошибок (${audit.errors.length}).`,
                '#ff5555'
            );

            if (this.gcodeEditor && firstErr?.line) {
                this.gcodeEditor.gotoLine(firstErr.line, 0, true);
                this.gcodeEditor.scrollToLine(firstErr.line - 1, true, true, () => {
                });
            }
            return;
        }

        if (audit.warnings.length > 0) {
            for (const warn of audit.warnings) {
                this.appendLog(`[WARN] Строка ${warn.line}: ${warn.message}`, '#f6be04');
            }
        }

        // Модальное окно подтверждения старта в стилистике сайта
        const confirmed = await this.showStartConfirmModal({
            totalLines: queueItems.length,
            warnings: audit.warnings
        });

        if (!confirmed) {
            this.appendLog('[WARN] Запуск программы отменён оператором.', '#f6be04');
            return;
        }

        await this.sendLine('M5', true);
        await this.sendLine('G90', true);

        this.clearEditorHighlights();
        this.gcodeQueue = queueItems;
        this.totalLines = queueItems.length;
        this.sentLines = 0;
        this.ackedLines = 0;
        this.inFlightLengths = [];

        this.inFlightItems = [];
        this.bytesInFlight = 0;

        this.bytesInFlight = 0;
        this.isPausedWithJog = false;
        this._pauseSnapshot = null;
        this.isStreaming = true;

        this.updateProgressUI(0, this.totalLines);

        this.appendLog(
            `[STREAM] Запуск (${this.totalLines} кадров | Буфер: ${this.plannerBlocks} кадров / ${this.rxBufferSize + 1} байт)...`,
            '#25fa70'
        );

        this._buildStreamSegmentMap(queueItems);
        this.startJobTimer();
        await this.fillGcodeBuffer();
    }


    async startGcodeStream_Z() {
        if (!this.isConnected) {
            this.appendLog('[WARN] Сначала подключите COM-порт станка.', '#f6be04');
            return;
        }

        if (this.isEmergencyJog) {
            this.exitEmergencyJogMode();
        }

        const upperState = (this.state || '').toUpperCase();

        if (upperState.startsWith('ALARM')) {
            this.appendLog('[ERROR] Контроллер в состоянии ALARM! Сначала выполните $H (Home) или $X (Unlock).', '#ff5555');
            return;
        }

        if (this.isPausedWithJog) {
            await this.resumeGcodeAfterJog();
            return;
        }

        if (upperState.startsWith('HOLD') || upperState.startsWith('DOOR')) {
            this.resumeJobTimer();
            await this.sendRealtimeChar('~');
            return;
        }

        if (this.isStreaming) {
            this.appendLog('[WARN] Программа уже выполняется.', '#f6be04');
            return;
        }

        const rawGcode = this.gcodeEditor?.getValue?.()
            || window.editorFanera?.editor?.getValue?.()
            || '';

        const queueItems = [];
        rawGcode.split(/\r?\n/).forEach((rawLine, idx) => {
            const cleaned = rawLine.replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim();
            if (cleaned.length > 0) {
                queueItems.push({text: cleaned, rowIndex: idx});
            }
        });

        if (queueItems.length === 0) {
            this.appendLog('[WARN] Нет G-кода для выполнения в редакторе.', '#f6be04');
            return;
        }

        const audit = this.validateGcodeProgram(queueItems, this.preflightRules || {});

        if (!audit.valid) {
            for (const err of audit.errors) {
                this.appendLog(`[ERROR] Строка ${err.line}: ${err.message}`, '#ff5555');
            }
            const firstErr = audit.errors[0];
            this.appendLog(
                `[STOP] Запуск отменён из-за критических ошибок (${audit.errors.length}).`,
                '#ff5555'
            );

            if (this.gcodeEditor && firstErr?.line) {
                this.gcodeEditor.gotoLine(firstErr.line, 0, true);
                this.gcodeEditor.scrollToLine(firstErr.line - 1, true, true, () => {
                });
            }
            return;
        }

        if (audit.warnings.length > 0) {
            for (const warn of audit.warnings) {
                this.appendLog(`[WARN] Строка ${warn.line}: ${warn.message}`, '#f6be04');
            }

            const previewList = audit.warnings
                .slice(0, 5)
                .map(w => `• Строка ${w.line}: ${w.message}`)
                .join('\n');
            const moreText = audit.warnings.length > 5
                ? `\n...и ещё предупреждений: ${audit.warnings.length - 5}`
                : '';

            const confirmed = window.confirm(
                `Обнаружены предупреждения перед запуском (${audit.warnings.length}):\n\n${previewList}${moreText}\n\nПродолжить выполнение программы?`
            );

            if (!confirmed) {
                this.appendLog('[WARN] Запуск отменён оператором.', '#f6be04');
                return;
            }
        }

        await this.sendLine('M5', true);
        await this.sendLine('G90', true);

        this.clearEditorHighlights();
        this.gcodeQueue = queueItems;
        this.totalLines = queueItems.length;
        this.sentLines = 0;
        this.ackedLines = 0;
        this.inFlightLengths = [];
        this.bytesInFlight = 0;
        this.isPausedWithJog = false;
        this._pauseSnapshot = null;
        this.isStreaming = true;

        this.updateProgressUI(0, this.totalLines);

        this.appendLog(
            `[STREAM] Запуск (${this.totalLines} кадров | Буфер: ${this.plannerBlocks} кадров / ${this.rxBufferSize + 1} байт)...`,
            '#25fa70'
        );

        this.startJobTimer();
        await this.fillGcodeBuffer();
    }

    showStartConfirmModal({totalLines, warnings = []}) {
        return new Promise((resolve) => {

            const rootContainer = this.parent.querySelector('.cnc-root') || this.parent;
            const existing = rootContainer.querySelector('.cnc-modal-backdrop');
            if (existing) existing.remove();

            //const existing = this.parent.querySelector('.cnc-modal-backdrop');
            //if (existing) existing.remove();


            const modeLabels = {
                laser: 'ЛАЗЕР ($32=1)',
                mill: 'ФРЕЗЕР ($32=0)',
                foam: `ПЕНОРЕЗ (${this.mirrorFoamX ? 'L — зеркальный' : 'R — прямой'})`
            };

            const estTime = this.formatDuration(this._estimatedTotalSec || 0);
            const fileName = this._currentGcodeFileName || 'Буфер редактора';

            const warningsHtml = warnings.length > 0
                ? `
                    <div class="cnc-modal-warnings">
                        <div class="cnc-modal-warn-title">⚠ Предупреждения перед запуском (${warnings.length}):</div>
                        <ul class="cnc-modal-warn-list">
                            ${warnings.slice(0, 6).map(w => `<li><b>Стр. ${w.line}:</b> ${w.message}</li>`).join('')}
                            ${warnings.length > 6 ? `<li>...и ещё ${warnings.length - 6}</li>` : ''}
                        </ul>
                    </div>
                `
                : '';

            const backdrop = document.createElement('div');
            backdrop.className = 'cnc-modal-backdrop';
            backdrop.innerHTML = `
                <div class="cnc-modal-dialog" role="dialog" aria-modal="true">
                    <div class="cnc-modal-header">
                        <span>ПОДТВЕРЖДЕНИЕ ЗАПУСКА ПРОГРАММЫ</span>
                        <button type="button" class="cnc-btn-mini" data-action="cancel" title="Закрыть (Esc)">✕</button>
                    </div>
                    <div class="cnc-modal-body">
                        <div class="cnc-modal-summary">
                            <div class="cnc-modal-row">
                                <span>Файл / источник:</span>
                                <b>${fileName}</b>
                            </div>
                            <div class="cnc-modal-row">
                                <span>Режим работы:</span>
                                <b>${modeLabels[this.mode] || this.mode}</b>
                            </div>
                            <div class="cnc-modal-row">
                                <span>Кадров к выполнению:</span>
                                <b>${totalLines}</b>
                            </div>
                            <div class="cnc-modal-row">
                                <span>Прогноз времени:</span>
                                <b>~${estTime}</b>
                            </div>
                        </div>
                        ${warningsHtml}
                        <div class="cnc-modal-notice">
                            Убедитесь, что рабочая зона свободна, заготовка закреплена, а нулевые координаты (WPos) выставлены верно.
                        </div>
                    </div>
                    <div class="cnc-modal-footer">
                        <button type="button" class="cnc-btn" data-action="cancel">Отмена</button>
                        <button type="button" class="cnc-btn cnc-btn-green" data-action="confirm">▶ Запустить выполнение</button>
                    </div>
                </div>
            `;

            const cleanup = (result) => {
                document.removeEventListener('keydown', onKeyDown);
                backdrop.remove();
                resolve(result);
            };

            const onKeyDown = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    cleanup(false);
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    cleanup(true);
                }
            };

            backdrop.addEventListener('click', (e) => {
                if (e.target === backdrop) cleanup(false);
            });

            backdrop.querySelectorAll('[data-action="cancel"]').forEach(btn => {
                btn.addEventListener('click', () => cleanup(false));
            });

            const confirmBtn = backdrop.querySelector('[data-action="confirm"]');
            confirmBtn?.addEventListener('click', () => cleanup(true));

            document.addEventListener('keydown', onKeyDown);
//            this.parent.appendChild(backdrop);

            rootContainer.appendChild(backdrop);
            confirmBtn?.focus();
        });
    }


    async fillGcodeBuffer() {
        if (!this.isStreaming || this._fillingBuffer || this.isPausedWithJog) return;
        this._fillingBuffer = true;

        try {
            while (this.isStreaming && this.gcodeQueue.length > 0) {
                const item = this.gcodeQueue[0];
                const lineBytes = new TextEncoder().encode(item.text).length + 1;

                if (this.bytesInFlight > 0 && (this.bytesInFlight + lineBytes > this.rxBufferSize)) {
                    break;
                }

                this.gcodeQueue.shift();
                this.inFlightItems.push({bytes: lineBytes, rowIndex: item.rowIndex});
                this.bytesInFlight += lineBytes;
                this.sentLines++;

                this.markEditorLineSent(item.rowIndex);
                this.appendLog(`> [L${item.rowIndex + 1}] ${item.text}`, '#e5e9f0');
                await this.sendLine(item.text, true);
            }
        } finally {
            this._fillingBuffer = false;
        }
    }

    updateDroUI() {
        if (this.ui['wpos-x']) this.ui['wpos-x'].textContent = this.wpos.x.toFixed(3);
        if (this.ui['wpos-y']) this.ui['wpos-y'].textContent = this.wpos.y.toFixed(3);
        if (this.ui['wpos-z']) this.ui['wpos-z'].textContent = this.wpos.z.toFixed(3);
        if (this.ui['wpos-a']) this.ui['wpos-a'].textContent = this.wpos.a.toFixed(3);

        if (this.ui['mpos-x']) this.ui['mpos-x'].textContent = this.mpos.x.toFixed(3);
        if (this.ui['mpos-y']) this.ui['mpos-y'].textContent = this.mpos.y.toFixed(3);
        if (this.ui['mpos-z']) this.ui['mpos-z'].textContent = this.mpos.z.toFixed(3);
        if (this.ui['mpos-a']) this.ui['mpos-a'].textContent = this.mpos.a.toFixed(3);

        // Обновляем 3D-инструмент по реальным координатам WPos ТОЛЬКО во время работы или ручного JOG.
        // В режиме простоя (IDLE) позиция инструмента управляeтся курсором в редакторе G-Code.
        const upperState = (this.state || '').toUpperCase();
        const isMachineMoving =
            this.isStreaming ||
            this._waitingMotionFinish ||
            this.isPausedWithJog ||
            upperState === 'RUN' ||
            upperState === 'JOG' ||
            upperState === 'HOME';

        if (isMachineMoving) {
            this.viewer3d?.updateToolPosition(
                this.wpos,
                this.mode,
                this.axisCount,
                this.foamSpanX,
                this.mirrorFoamX
            );
            if (this.isStreaming || this._waitingMotionFinish) {
                this._syncActiveRowWithWpos();
            }
        }
    }


    resetStreamState() {
        this.isStreaming = false;
        this._fillingBuffer = false;
        this._waitingMotionFinish = false;
        this.isPausedWithJog = false;
        this._pauseSnapshot = null;
        this.gcodeQueue = [];
        this.inFlightLengths = [];

        this.inFlightItems = [];
        this.bytesInFlight = 0;

        this._streamSegments = [];
        this._ackedMaxRowIndex = -1;
        this._lastHighlightedRow = -1;


        this.bytesInFlight = 0;
        this.stopJobTimer(false);
    }

    setBadgeState(newState) {
        this.state = String(newState || 'OFFLINE');
        const upper = this.state.toUpperCase();

        const badge = this.ui?.['badge'];
        if (!badge) return;

        badge.textContent = upper;
        badge.className = 'cnc-badge';

        if (upper === 'OFFLINE') badge.classList.add('state-offline');
        else if (upper === 'IDLE') badge.classList.add('state-idle');
        else if (upper === 'RUN' || upper === 'JOG' || upper === 'HOME') badge.classList.add('state-run');
        else if (upper.startsWith('HOLD') || upper.startsWith('DOOR')) badge.classList.add('state-hold');
        else if (upper.startsWith('ALARM')) badge.classList.add('state-alarm');

        if (this._waitingMotionFinish && upper === 'IDLE') {
            this._waitingMotionFinish = false;
            this.stopJobTimer(false);
            this.clearEditorHighlights();
            this.gcodeEditor?.clearSelection?.();
            this.appendLog('[STREAM] Выполнение программы успешно завершено!', '#25fa70');
        }
    }

    updateConnectionUI(connected) {
        if (this.ui?.['btn-connect']) this.ui['btn-connect'].disabled = connected;
        if (this.ui?.['btn-disconnect']) this.ui['btn-disconnect'].disabled = !connected;
    }

    updateEnableJogUI() {
        const val37 = Number(this.machine?.raw?.[37] ?? 0);
        this.enableJog = val37 > 0;
        this.ui?.['btn-enable-jog']?.classList.toggle('sync-active', this.enableJog);
    }

    appendLog(text, color = '#d8dee9') {
        const logBox = this.ui?.['log'];
        if (!logBox) return;

        if (text.includes('[ERROR]') || text.includes('ALARM:') || text.includes('error:')) {
            this.playAlertTone('error');
        } else if (text.includes('[STREAM] Выполнение программы успешно завершено!')) {
            this.playAlertTone('done');
        }

        const line = document.createElement('div');
        line.style.color = color;
        line.textContent = text;
        logBox.appendChild(line);

        while (logBox.childNodes.length > 300) {
            logBox.removeChild(logBox.firstChild);
        }
        logBox.scrollTop = logBox.scrollHeight;
    }

    parseBuildInfo(msg) {
        if (msg.startsWith('[AXS:')) {
            const match = /^\[AXS:(\d+):([A-Z]+)]/i.exec(msg);
            if (match) {
                const count = Number(match[1]);
                const letters = match[2].toUpperCase().split('');
                if (count > 0) {
                    this.axisCount = count;
                    this.axisNames = letters;
                    this._hasExplicitAxes = true;
                }
            }
            return true;
        }

        if (msg.startsWith('[N_AXIS:')) {
            const match = /^\[N_AXIS:\s*(\d+)]/i.exec(msg);
            if (match) {
                const count = Number(match[1]);
                if (count > 0) {
                    this.axisCount = count;
                }
            }
            return true;
        }

        if (msg.startsWith('[DIN:')) {
            const match = /^\[DIN:\s*([A-Z0-9]+),/i.exec(msg);
            if (match) {
                const dinStr = match[1].toUpperCase();
                const candidate4th = dinStr[3];
                if (['A', 'B', 'C', 'U', 'V', 'W'].includes(candidate4th)) {
                    this.axisNames = ['X', 'Y', 'Z', candidate4th];
                    this._hasExplicitAxes = true;
                }
            }
            return true;
        }

        if (msg.startsWith('[OPT:')) {
            const parts = msg.slice(5, -1).split(',');

            const planner = Number(parts[1]);
            if (planner > 0) {
                this.plannerBlocks = planner;
            }

            const rxSize = Number(parts[2]);
            if (rxSize > 0) {
                this.rxBufferSize = Math.max(64, rxSize - 1);
            }

            if (parts.length >= 4 && !this._hasExplicitAxes) {
                const count = Number(parts[3]);
                if (count > 0) {
                    this.axisCount = count;
                    this.axisNames = ['X', 'Y', 'Z', 'A', 'B', 'C'].slice(0, count);
                }
            }
            return true;
        }

        if (msg.startsWith('[VER:')) {
            this.firmwareVersion = msg.slice(5, -1);
            return true;
        }

        if (msg.startsWith('[FIRMWARE:')) {
            this.firmwareName = msg.slice(10, -1);
            return true;
        }

        return false;
    }

    async detectFourthAxisLetter() {
        if (this.axisCount < 4) return null;
        if (this._hasExplicitAxes && this.axisNames[3]) {
            return this.axisNames[3];
        }

        const candidates = ['A', 'B', 'C', 'U', 'V', 'W'];
        await this.sendLine('G91', true);

        for (const letter of candidates) {
            const isOk = await new Promise((resolve) => {
                const timer = setTimeout(() => resolve(false), 400);
                this._probeAxisResolve = (ok) => {
                    clearTimeout(timer);
                    this._probeAxisResolve = null;
                    resolve(ok);
                };
                this.sendLine(`G0 ${letter}0`, true);
            });

            if (isOk) {
                this.axisNames[3] = letter;
                this._hasExplicitAxes = true;
                break;
            }
        }

        await this.sendLine('G90', true);
        return this.axisNames[3] || 'A';
    }

    setSyncJog(enabled) {
        this.syncJog = Boolean(enabled);
        this.ui?.['btn-sync-jog']?.classList.toggle('sync-active', this.syncJog);
        this.ui?.['crosses-wrapper']?.classList.toggle('sync-active', this.syncJog);

        if (this.syncJog && this.mode === 'foam') {
            this.setAllJogSteps(1);
        }
    }

    readBuildInfo(silent = true) {
        return new Promise((resolve) => {
            this._readingBuildInfo = true;
            this._silentBuildInfo = silent;
            this._hasExplicitAxes = false;

            this.axisCount = 3;
            this.axisNames = ['X', 'Y', 'Z'];
            this.rxBufferSize = 127;
            this.plannerBlocks = 15;
            this.firmwareName = '';
            this.firmwareVersion = '';

            const finish = () => {
                if (!this._readingBuildInfo) return;
                this._readingBuildInfo = false;
                this._onBuildInfoReady = null;
                resolve({
                    axisCount: this.axisCount,
                    axisNames: this.axisNames,
                    rxBufferSize: this.rxBufferSize,
                    plannerBlocks: this.plannerBlocks,
                    firmwareName: this.firmwareName
                });
            };

            const timeout = setTimeout(finish, 1500);
            this._onBuildInfoReady = () => {
                clearTimeout(timeout);
                finish();
            };

            this.sendLine('$I', silent);
        });
    }

    async emergencyStop() {
        // Второй этап: завершаем аварийный отвод и возвращаем обычный режим JOG
        if (this.isEmergencyJog) {
            this.exitEmergencyJogMode();
            this.appendLog('[STOP] Аварийный отвод завершён. Готов к работе.', '#25fa70');
            return;
        }

        // Первый этап: останавливаем подачу кадров из JS
        this.resetStreamState();

        if (!this.isConnected) {
            this.appendLog('[STOP] Аварийный сброс программы (офлайн).', '#ff5555');
            return;
        }

        // 1. Гасим накал струны / шпиндель и тормозим движение (!) без потери шагов
        await this.sendLine('M5', true);
        await this.sendRealtimeChar('!');
        await this._waitForHoldComplete(2000);

        // 2. Очищаем буфер планировщика (0x18), рабочие координаты WCO/WPos сохраняются
        await this.sendRealtimeByte(0x18);

        // 3. Ждём завершения перезапуска парсера и получаем актуальный статус контроллера
        await this._waitForFreshStatusAfterReset(500);
        if ((this.state || '').toUpperCase().startsWith('ALARM')) {
            await this.sendLine('$X', true);
            await this._waitForFreshStatusAfterReset(300);
        }

        // 4. Активируем кнопки аварийного отвода (шаг 10 мм, аварийная F; для пенореза — синхронно)
        this.enterEmergencyJogMode();

        const feed = this.getAxisFeed('X');
        const toolLabel = this.mode === 'foam'
            ? 'Струна остановлена и обесточена'
            : 'Шпиндель/лазер остановлен и выключен';
        this.appendLog(
            `[EMERGENCY JOG] ${toolLabel}, координаты сохранены. Отведите инструмент (F=${feed} мм/мин), затем нажмите кнопку ещё раз.`,
            '#ff6600'
        );
    }

    _waitForFreshStatusAfterReset(timeoutMs = 500) {
        return new Promise((resolve) => {
            const start = Date.now();
            const baselineTs = this._lastStatusAt;
            this.sendRealtimeChar('?');

            const timer = setInterval(() => {
                if (this._lastStatusAt > baselineTs || Date.now() - start >= timeoutMs) {
                    clearInterval(timer);
                    resolve();
                } else {
                    this.sendRealtimeChar('?');
                }
            }, 60);
        });
    }

    clearEditorHighlights() {
        if (!this.gcodeEditor?.session) return;
        const session = this.gcodeEditor.session;

        for (const markerId of this._sentMarkers) {
            session.removeMarker(markerId);
        }
        this._sentMarkers = [];

        if (this._activeLineMarker !== null) {
            session.removeMarker(this._activeLineMarker);
            this._activeLineMarker = null;
        }

        this.viewer3d?.setProgressLine(-1, false);

        // Возвращаем курсор на нулевую (первую) строку и прокручиваем вверх
        this.gcodeEditor.gotoLine(1, 0, false);
        this.gcodeEditor.scrollToLine(0, false, false, () => {
        });
        this.gcodeEditor.clearSelection();

    }


    markEditorLineSent(rowIndex) {
        if (!this.gcodeEditor?.session || rowIndex < 0) return;

        const Range = window.ace?.require?.('ace/range')?.Range;
        if (!Range) return;

        const sentId = this.gcodeEditor.session.addMarker(
            new Range(rowIndex, 0, rowIndex, 1),
            'ace_gcode_sent_line',
            'fullLine',
            false
        );
        this._sentMarkers.push(sentId);
    }

    highlightEditorLine(rowIndex) {
        if (!this.gcodeEditor?.session || rowIndex < 0) return;

        const session = this.gcodeEditor.session;
        const Range = window.ace?.require?.('ace/range')?.Range;

        if (Range) {
            if (this._activeLineMarker !== null) {
                session.removeMarker(this._activeLineMarker);
            }

            this._activeLineMarker = session.addMarker(
                new Range(rowIndex, 0, rowIndex, 1),
                'ace_gcode_active_line',
                'fullLine',
                false
            );
        }

        this.gcodeEditor.gotoLine(rowIndex + 1, 0, false);
        this.gcodeEditor.scrollToLine(rowIndex, true, false, () => {});
        this._syncLineSliderBounds(rowIndex);
        this.viewer3d?.setProgressLine(rowIndex, false);
    }


    resumeJog(towerId) {
        const job = this._jogTargets[towerId];
        if (!job) {
            this.appendLog(`[WARN] Стойка ${towerId}: нет прерванной команды JOG.`, '#f6be04');
            return;
        }

        let movePart = '';
        for (const uiAxis of job.axes) {
            const realAxis = uiAxis === 'A' ? this.getFourthAxisLetter() : uiAxis;
            const targetVal = job.coords[uiAxis.toLowerCase()].toFixed(4);
            movePart += `${realAxis}${targetVal}`;
        }

        this._jogWasCanceled = false;
        const blockLabel = this.mode === 'foam' ? `Стойка ${towerId}` : (towerId === 1 ? 'XY' : 'Z/A');
        const resumeCmd = `$J=G21G90${movePart}F${job.feed}`;
        this.appendLog(`> [RESUME ${blockLabel}] ${resumeCmd}`, '#24C7ED');
        this.sendLine(resumeCmd, true);
    }

    async pauseGcodeWithJog() {
        if (!this.isConnected) return;

        const upperState = (this.state || '').toUpperCase();

        if (!this.isStreaming && !upperState.startsWith('RUN')) {
            this.pauseJobTimer();
            await this.sendRealtimeChar('!');
            return;
        }

        await this.sendRealtimeChar('!');
        this.isPausedWithJog = true;
        this.pauseJobTimer();

        await this._waitForHoldComplete(2000);

        const sVal = this.mode === 'foam'
            ? Math.round((this.wirePowerPercent / 100) * this.maxPowerS)
            : Math.round((this.laserPowerPercent / 100) * this.maxPowerS);

        this._pauseSnapshot = {
            wpos: {...this.wpos},
            sValue: sVal,
            mode: this.mode
        };

        await this.sendRealtimeByte(0x84);

        this.appendLog(
            `[PAUSE] Точка сохранена: X${this._pauseSnapshot.wpos.x.toFixed(3)} Y${this._pauseSnapshot.wpos.y.toFixed(3)} Z${this._pauseSnapshot.wpos.z.toFixed(3)}` +
            (this.axisCount >= 4 ? ` ${this.getFourthAxisLetter()}${this._pauseSnapshot.wpos.a.toFixed(3)}` : '') +
            '. Можно отъехать через JOG.',
            '#f6be04'
        );
    }

    async resumeGcodeAfterJog() {
        if (!this.isConnected) return;

        if (!this.isPausedWithJog || !this._pauseSnapshot) {
            this.resumeJobTimer();
            await this.sendRealtimeChar('~');
            return;
        }

        const snap = this._pauseSnapshot;
        const fourth = this.getFourthAxisLetter();

        const moved =
            Math.abs(this.wpos.x - snap.wpos.x) > 0.005 ||
            Math.abs(this.wpos.y - snap.wpos.y) > 0.005 ||
            Math.abs(this.wpos.z - snap.wpos.z) > 0.005 ||
            (this.axisCount >= 4 && Math.abs(this.wpos.a - snap.wpos.a) > 0.005);

        if (moved) {
            this.appendLog('[RESUME] Возврат в точку приостановки...', '#24C7ED');
            const returnFeed = this.getAxisFeed('X');

            if (this.mode !== 'foam') {
                // Для лазера/фрезера: сначала возвращаем XY (и поворотную A), затем опускаем Z
                let xyMove = `X${snap.wpos.x.toFixed(4)}Y${snap.wpos.y.toFixed(4)}`;
                if (this.axisCount >= 4) {
                    xyMove += `${fourth}${snap.wpos.a.toFixed(4)}`;
                }
                await this.sendLine(`$J=G21G90${xyMove}F${returnFeed}`, true);
                await this._waitUntilPositionReached({
                    ...this.wpos,
                    x: snap.wpos.x,
                    y: snap.wpos.y,
                    a: snap.wpos.a
                }, 15000);

                const zFeed = this.getAxisFeed('Z');
                await this.sendLine(`$J=G21G90Z${snap.wpos.z.toFixed(4)}F${zFeed}`, true);
                await this._waitUntilPositionReached(snap.wpos, 15000);
            } else {
                // Для пенореза: одновременный возврат всех осей порталов
                let returnMove = `X${snap.wpos.x.toFixed(4)}Y${snap.wpos.y.toFixed(4)}Z${snap.wpos.z.toFixed(4)}`;
                if (this.axisCount >= 4) {
                    returnMove += `${fourth}${snap.wpos.a.toFixed(4)}`;
                }
                await this.sendLine(`$J=G21G90${returnMove}F${returnFeed}`, true);
                await this._waitUntilPositionReached(snap.wpos, 15000);
            }
        }

        this.isPausedWithJog = false;
        this._pauseSnapshot = null;

        this.appendLog('[RESUME] Позиция восстановлена. Продолжение работы (~)...', '#25fa70');
        this.resumeJobTimer();
        await this.sendRealtimeChar('~');

        if (this.isStreaming) {
            this.fillGcodeBuffer();
        }
    }

    _waitForHoldComplete(timeoutMs = 2000) {
        return new Promise((resolve) => {
            const start = Date.now();
            const timer = setInterval(() => {
                const upper = (this.state || '').toUpperCase();
                const holdDone = (upper.startsWith('HOLD') && (this.rawSubState === '0' || this.rawSubState === '')) || upper === 'IDLE';
                if (holdDone || Date.now() - start > timeoutMs) {
                    clearInterval(timer);
                    resolve();
                }
            }, 50);
        });
    }

    _waitUntilPositionReached(target, timeoutMs = 15000) {
        return new Promise((resolve) => {
            const start = Date.now();
            const timer = setInterval(() => {
                const dx = Math.abs(this.wpos.x - target.x);
                const dy = Math.abs(this.wpos.y - target.y);
                const dz = Math.abs(this.wpos.z - target.z);
                const da = this.axisCount >= 4 ? Math.abs(this.wpos.a - target.a) : 0;

                if ((dx < 0.01 && dy < 0.01 && dz < 0.01 && da < 0.01) || Date.now() - start > timeoutMs) {
                    clearInterval(timer);
                    resolve();
                }
            }, 80);
        });
    }

    enterEmergencyJogMode() {
        this.isEmergencyJog = true;
        this._prevSyncJogState = this.syncJog;

        // В режиме пенореза принудительно включаем синхронное управление парами X-A и Y-Z
        if (this.mode === 'foam' && this.axisCount >= 4) {
            this.setSyncJog(true);
        }

        // Устанавливаем шаг 10 мм на всех осях сразу
        this.setAllJogSteps(10);

        this.ui?.['crosses-wrapper']?.classList.add('emergency-jog-active');
        if (this.ui?.['btn-stop']) {
            this.ui['btn-stop'].textContent = 'Reset';
        }
    }

    exitEmergencyJogMode() {
        this.isEmergencyJog = false;
        this.ui?.['crosses-wrapper']?.classList.remove('emergency-jog-active');

        if (this.ui?.['btn-stop']) {
            this.ui['btn-stop'].textContent = 'Авария';
        }

        if (this.mode === 'foam' && this.axisCount >= 4) {
            this.setSyncJog(this._prevSyncJogState);
        }
    }

    updateLaserModeUI() {
        const isLaser = this.mode === 'laser';

        // Кнопка фокусировки (1%) активна только в режиме лазера
        if (this.ui?.['btn-laser-focus']) {
            this.ui['btn-laser-focus'].disabled = !isLaser;
        }

        // Совместимость со старой кнопкой LASER/MILL
        const btn = this.ui?.['btn-laser-frezer'];
        if (btn) {
            const fwLaser = Boolean(this.machine?.spindle?.laserMode);
            btn.textContent = fwLaser ? 'LASER' : 'MILL';
            btn.classList.toggle('cnc-btn-purple', fwLaser);
            btn.classList.toggle('cnc-btn-blue', !fwLaser);
        }
    }

    _parseGcodeToBlocks(rawGcode) {
        const lines = rawGcode.split(/\r?\n/);
        const cfg = this.machine;
        const hasCfg = Object.keys(cfg?.raw || {}).length > 0;
        const fourthKey = this.getFourthAxisLetter().toLowerCase();

        const maxVel = {
            x: ((hasCfg && cfg.maxRate.x > 0) ? cfg.maxRate.x : 3000) / 60,
            y: ((hasCfg && cfg.maxRate.y > 0) ? cfg.maxRate.y : 3000) / 60,
            z: ((hasCfg && cfg.maxRate.z > 0) ? cfg.maxRate.z : 1000) / 60,
            a: ((hasCfg && cfg.maxRate.a > 0) ? cfg.maxRate.a : 3000) / 60
        };

        const maxAccel = {
            x: (hasCfg && cfg.acceleration.x > 0) ? cfg.acceleration.x : 300,
            y: (hasCfg && cfg.acceleration.y > 0) ? cfg.acceleration.y : 300,
            z: (hasCfg && cfg.acceleration.z > 0) ? cfg.acceleration.z : 150,
            a: (hasCfg && cfg.acceleration.a > 0) ? cfg.acceleration.a : 300
        };

        const junctionDev = (hasCfg && Number(cfg.raw[11]) > 0) ? Number(cfg.raw[11]) : 0.01;

        let pos = {x: this.wpos.x || 0, y: this.wpos.y || 0, z: this.wpos.z || 0, a: this.wpos.a || 0};
        let motionMode = 0;
        let isRelative = false;
        let unitScale = 1.0;
        let feedRate = 1000;
        let plane = 'G17';

        const blocks = [];

        for (const rawLine of lines) {
            const clean = rawLine.replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim().toUpperCase();
            if (!clean || clean.startsWith('$')) continue;

            const byteLen = clean.length + 1;
            const tokens = clean.match(/[A-Z][+-]?\d*\.?\d+/g);
            if (!tokens) continue;

            let target = {...pos};
            let iOff = 0, jOff = 0, kOff = 0, rVal = null;
            let hasMove = false;
            let dwellSeconds = 0;
            let isDwell = false;

            for (const tok of tokens) {
                const letter = tok[0];
                const val = parseFloat(tok.slice(1));
                if (Number.isNaN(val)) continue;

                if (letter === 'G') {
                    const g = Math.round(val * 10) / 10;
                    if (g === 0 || g === 1 || g === 2 || g === 3) motionMode = g;
                    else if (g === 4) isDwell = true;
                    else if (g === 17 || g === 18 || g === 19) plane = `G${g}`;
                    else if (g === 20) unitScale = 25.4;
                    else if (g === 21) unitScale = 1.0;
                    else if (g === 90) isRelative = false;
                    else if (g === 91) isRelative = true;
                } else if (letter === 'F') {
                    feedRate = val * unitScale;
                } else if (letter === 'P' && isDwell) {
                    dwellSeconds = val;
                } else if (letter === 'X') {
                    target.x = isRelative ? pos.x + val * unitScale : val * unitScale;
                    hasMove = true;
                } else if (letter === 'Y') {
                    target.y = isRelative ? pos.y + val * unitScale : val * unitScale;
                    hasMove = true;
                } else if (letter === 'Z') {
                    target.z = isRelative ? pos.z + val * unitScale : val * unitScale;
                    hasMove = true;
                } else if (letter === fourthKey.toUpperCase() || letter === 'A') {
                    target.a = isRelative ? pos.a + val * unitScale : val * unitScale;
                    hasMove = true;
                } else if (letter === 'I') iOff = val * unitScale;
                else if (letter === 'J') jOff = val * unitScale;
                else if (letter === 'K') kOff = val * unitScale;
                else if (letter === 'R') rVal = val * unitScale;
            }

            if (isDwell && dwellSeconds > 0) {
                blocks.push({isDwell: true, dwellSeconds, isRapid: false, dist: 0, byteLen});
                continue;
            }
            if (!hasMove) continue;

            const dx = target.x - pos.x;
            const dy = target.y - pos.y;
            const dz = target.z - pos.z;
            const da = target.a - pos.a;

            let dist = 0;

            if (motionMode === 2 || motionMode === 3) {
                let p1 = 0, p2 = 0, c1 = 0, c2 = 0, linearDelta = 0;
                if (plane === 'G17') {
                    p1 = dx;
                    p2 = dy;
                    c1 = iOff;
                    c2 = jOff;
                    linearDelta = dz;
                } else if (plane === 'G18') {
                    p1 = dz;
                    p2 = dx;
                    c1 = kOff;
                    c2 = iOff;
                    linearDelta = dy;
                } else {
                    p1 = dy;
                    p2 = dz;
                    c1 = jOff;
                    c2 = kOff;
                    linearDelta = dx;
                }

                let radius = rVal !== null ? Math.abs(rVal) : Math.hypot(c1, c2);
                if (radius > 0) {
                    const startAngle = Math.atan2(-c2, -c1);
                    const endAngle = Math.atan2(p2 - c2, p1 - c1);
                    const TAU = 2 * Math.PI;

                    let sweep = (motionMode === 2 ? (startAngle - endAngle) : (endAngle - startAngle)) % TAU;
                    if (sweep < 0) sweep += TAU;
                    if (sweep <= 1e-6 || TAU - sweep <= 1e-6) {
                        sweep = TAU;
                    }

                    dist = Math.hypot(radius * sweep, linearDelta);
                } else {
                    dist = Math.hypot(dx, dy, dz);
                }
            } else {
                dist = (this.mode === 'foam' && this.axisCount >= 4)
                    ? Math.max(Math.hypot(dx, dy), Math.hypot(dz, da))
                    : Math.hypot(dx, dy, dz, da);
            }


            if (dist < 1e-6) {
                pos = {...target};
                continue;
            }

            const isRapid = motionMode === 0;
            const deltas = {x: Math.abs(dx), y: Math.abs(dy), z: Math.abs(dz), a: Math.abs(da)};
            let segMaxVel = isRapid ? Infinity : Math.max(0.1, feedRate / 60);
            let segAccel = Infinity;

            for (const ax of ['x', 'y', 'z', 'a']) {
                if (deltas[ax] > 1e-6) {
                    const ratio = deltas[ax] / dist;
                    segMaxVel = Math.min(segMaxVel, maxVel[ax] / ratio);
                    segAccel = Math.min(segAccel, maxAccel[ax] / ratio);
                }
            }

            blocks.push({
                isRapid,
                dist,
                byteLen,
                vNominal: Number.isFinite(segMaxVel) ? segMaxVel : maxVel.x,
                accel: Number.isFinite(segAccel) ? segAccel : maxAccel.x,
                dir: {x: dx / dist, y: dy / dist, z: dz / dist, a: da / dist},
                maxJunctionVel: 0,
                vEntry: 0,
                vExit: 0
            });
            pos = {...target};
        }

        for (let i = 1; i < blocks.length; i++) {
            const prev = blocks[i - 1], curr = blocks[i];
            if (prev.isDwell || curr.isDwell) continue;

            const cosTheta = -(prev.dir.x * curr.dir.x + prev.dir.y * curr.dir.y + prev.dir.z * curr.dir.z + prev.dir.a * curr.dir.a);
            if (cosTheta > 0.9999) {
                curr.maxJunctionVel = 0;
            } else if (cosTheta < -0.9999) {
                curr.maxJunctionVel = Math.min(prev.vNominal, curr.vNominal);
            } else {
                const sinHalf = Math.sqrt(Math.max(0, 0.5 * (1 - cosTheta)));
                const cosHalf = Math.sqrt(Math.max(0, 0.5 * (1 + cosTheta)));
                if (cosHalf > 1e-5) {
                    const vJunc = Math.sqrt((Math.min(prev.accel, curr.accel) * junctionDev * sinHalf) / (1 - sinHalf));
                    curr.maxJunctionVel = Math.min(prev.vNominal, curr.vNominal, vJunc);
                }
            }
        }

        return blocks;
    }

    estimateGcodeTime(gcodeText = null, calcMode = 'buffer') {
        const raw = gcodeText ?? this.gcodeEditor?.getValue?.() ?? '';
        const blocks = this._parseGcodeToBlocks(raw);

        const maxPlannerBlocks = Math.max(4, this.plannerBlocks || 15);
        const maxRxBytes = Math.max(64, this.rxBufferSize || 127);

        let totalSeconds = 0, rapidSeconds = 0, workSeconds = 0;
        let totalDistance = 0, rapidDistance = 0;

        if (calcMode === 'ideal') {
            for (let i = 1; i < blocks.length; i++) {
                if (!blocks[i - 1].isDwell && !blocks[i].isDwell) {
                    blocks[i].vEntry = blocks[i].maxJunctionVel;
                    blocks[i - 1].vExit = blocks[i].maxJunctionVel;
                }
            }

            for (let i = blocks.length - 1; i >= 0; i--) {
                const b = blocks[i];
                if (b.isDwell) continue;
                const maxEntry = Math.sqrt(b.vExit * b.vExit + 2 * b.accel * b.dist);
                if (b.vEntry > maxEntry) {
                    b.vEntry = maxEntry;
                    if (i > 0 && !blocks[i - 1].isDwell) blocks[i - 1].vExit = b.vEntry;
                }
            }

            for (let i = 0; i < blocks.length; i++) {
                const b = blocks[i];
                if (b.isDwell) {
                    totalSeconds += b.dwellSeconds;
                    workSeconds += b.dwellSeconds;
                    continue;
                }

                const maxExit = Math.sqrt(b.vEntry * b.vEntry + 2 * b.accel * b.dist);
                if (b.vExit > maxExit) {
                    b.vExit = maxExit;
                    if (i + 1 < blocks.length && !blocks[i + 1].isDwell) blocks[i + 1].vEntry = b.vExit;
                }

                const dt = this._calcBlockSegmentTime(b.dist, b.vNominal, b.accel, b.vEntry, b.vExit);
                totalSeconds += dt;
                totalDistance += b.dist;
                if (b.isRapid) {
                    rapidSeconds += dt;
                    rapidDistance += b.dist;
                } else {
                    workSeconds += dt;
                }
            }

            return {totalSeconds, rapidSeconds, workSeconds, totalDistance, rapidDistance, calcMode: 'ideal'};
        }

        let currentEntryVel = 0;

        for (let i = 0; i < blocks.length; i++) {
            const curr = blocks[i];
            if (curr.isDwell) {
                totalSeconds += curr.dwellSeconds;
                workSeconds += curr.dwellSeconds;
                currentEntryVel = 0;
                continue;
            }

            const windowBlocks = [curr];
            let usedBytes = curr.byteLen;

            for (let j = i + 1; j < blocks.length && windowBlocks.length < maxPlannerBlocks; j++) {
                const nextB = blocks[j];
                if (nextB.isDwell || usedBytes + nextB.byteLen > maxRxBytes) break;
                windowBlocks.push(nextB);
                usedBytes += nextB.byteLen;
            }

            const vExits = new Array(windowBlocks.length).fill(0);
            for (let k = windowBlocks.length - 1; k >= 1; k--) {
                const wb = windowBlocks[k];
                const maxEntryForWb = Math.sqrt(vExits[k] * vExits[k] + 2 * wb.accel * wb.dist);
                vExits[k - 1] = Math.min(wb.maxJunctionVel, maxEntryForWb);
            }

            const vEntry = Math.min(currentEntryVel, curr.vNominal);
            let vExit = Math.min(vExits[0], curr.vNominal);

            const maxExit = Math.sqrt(vEntry * vEntry + 2 * curr.accel * curr.dist);
            if (vExit > maxExit) vExit = maxExit;

            let dt = this._calcBlockSegmentTime(curr.dist, curr.vNominal, curr.accel, vEntry, vExit);
            if (dt < 0.002) dt = 0.002;

            totalSeconds += dt;
            totalDistance += curr.dist;
            if (curr.isRapid) {
                rapidSeconds += dt;
                rapidDistance += curr.dist;
            } else {
                workSeconds += dt;
            }

            currentEntryVel = vExit;
        }

        return {totalSeconds, rapidSeconds, workSeconds, totalDistance, rapidDistance, calcMode: 'buffer'};
    }

    _calcBlockSegmentTime(dist, vNominal, accel, vEntry, vExit) {
        const dAccel = (vNominal * vNominal - vEntry * vEntry) / (2 * accel);
        const dDecel = (vNominal * vNominal - vExit * vExit) / (2 * accel);

        if (dAccel + dDecel <= dist) {
            return ((vNominal - vEntry) / accel) + ((dist - dAccel - dDecel) / vNominal) + ((vNominal - vExit) / accel);
        }
        const vPeak = Math.sqrt(accel * dist + 0.5 * (vEntry * vEntry + vExit * vExit));
        return ((vPeak - vEntry) + (vPeak - vExit)) / accel;
    }

    formatDuration(seconds) {
        const totalCentis = Math.max(0, Math.round((Number(seconds) || 0) * 100));
        const totalSec = Math.floor(totalCentis / 100);
        const centis = totalCentis % 100;

        const days = Math.floor(totalSec / 86400);
        const hrs = Math.floor((totalSec % 86400) / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        const secs = totalSec % 60;

        const pad = (n) => String(n).padStart(2, '0');
        const secStr = `${pad(secs)}.${pad(centis)}`;

        if (days > 0) {
            return `${days}д ${pad(hrs)}:${pad(mins)}:${secStr}`;
        }
        if (hrs > 0) {
            return `${pad(hrs)}:${pad(mins)}:${secStr}`;
        }
        return `${pad(mins)}:${secStr}`;
    }

    updateGcodeStatsUI() {
        if (!this.gcodeEditor) return;

        const count = this.gcodeEditor.session.getLength();
        const raw = this.gcodeEditor.getValue();

        const estBuffer = this.estimateGcodeTime(raw, 'buffer');
        const estIdeal = this.estimateGcodeTime(raw, 'ideal');

        const bufTotal = this.formatDuration(estBuffer.totalSeconds);
        const bufRapid = this.formatDuration(estBuffer.rapidSeconds);
        const idealTotal = this.formatDuration(estIdeal.totalSeconds);


        // Сохраняем дистанции рабочего и ускоренного ходов
        this._lastDistanceStats = {
            work: Math.max(0, estBuffer.totalDistance - estBuffer.rapidDistance),
            rapid: estBuffer.rapidDistance,
            total: estBuffer.totalDistance
        };

        if (this._lastAxisBounds) {
            this.updateGcodeBoundsUI(this._lastAxisBounds);
        }


        // Сохраняем полное прогнозируемое время в секундах для расчёта остатка
        this._estimatedTotalSec = estBuffer.totalSeconds;

        // Обновляем карточку «ВРЕМЯ»
        if (this.ui?.['time-estimated']) {
            this.ui['time-estimated'].textContent = bufTotal;
        }
        if (!this.isStreaming && !this._waitingMotionFinish && this.ui?.['time-remaining']) {
            this.ui['time-remaining'].textContent = bufTotal;
        }

        // Обновляем строку статистики в заголовке редактора G-кода
        if (this.ui?.['gcode-lines']) {
            this.ui['gcode-lines'].textContent = `${count} строк`;
            //this.ui['gcode-lines'].textContent = `${count} строк | ~${bufTotal} (G0: ~${bufRapid})`;
            this.ui['gcode-lines'].title =
                `С учётом буфера (${this.plannerBlocks} кадров / ${this.rxBufferSize + 1} Б): ~${bufTotal}\n` +
                `• Рабочий ход (G1/G2/G3): ~${this.formatDuration(estBuffer.workSeconds)} (${(estBuffer.totalDistance - estBuffer.rapidDistance).toFixed(1)} мм)\n` +
                `• Переходы (G0): ~${bufRapid} (${estBuffer.rapidDistance.toFixed(1)} мм)\n` +
                `Без ограничения буфера (идеально): ~${idealTotal}`;
        }

        const isPreviewMode = !this.isStreaming && !this._waitingMotionFinish && !this.isPausedWithJog;
        const cursorRow = this.gcodeEditor?.getCursorPosition?.()?.row ?? 0;

        this.viewer3d?.updateFromGcode(
            raw,
            {
                mode: this.mode,
                axisCount: this.axisCount,
                fourthLetter: this.getFourthAxisLetter(),
                foamSpanX: this.foamSpanX,
                mirrorFoamX: this.mirrorFoamX
            },
            false,
            (bounds) => {
                this.updateGcodeBoundsUI(bounds);
                // Обновляем позицию струны/инструмента ПОСЛЕ завершения парсинга в Web Worker,
                // чтобы не читать устаревший массив _rowEndPositions
                if (isPreviewMode) {
                    this.viewer3d?.setProgressLine(cursorRow, true);
                }
            }
        );

        if (!isPreviewMode) {
            this.viewer3d?.updateToolPosition(
                this.wpos,
                this.mode,
                this.axisCount,
                this.foamSpanX,
                this.mirrorFoamX
            );
        }
    }


    updateGcodeStatsUI_Z() {
        if (!this.gcodeEditor) return;

        const count = this.gcodeEditor.session.getLength();
        const raw = this.gcodeEditor.getValue();

        const estBuffer = this.estimateGcodeTime(raw, 'buffer');
        const estIdeal = this.estimateGcodeTime(raw, 'ideal');

        const bufTotal = this.formatDuration(estBuffer.totalSeconds);
        const bufRapid = this.formatDuration(estBuffer.rapidSeconds);
        const idealTotal = this.formatDuration(estIdeal.totalSeconds);

        // Сохраняем полное прогнозируемое время в секундах для расчёта остатка
        this._estimatedTotalSec = estBuffer.totalSeconds;

        // Обновляем карточку «ВРЕМЯ»
        if (this.ui?.['time-estimated']) {
            this.ui['time-estimated'].textContent = bufTotal;
        }
        if (!this.isStreaming && !this._waitingMotionFinish && this.ui?.['time-remaining']) {
            this.ui['time-remaining'].textContent = bufTotal;
        }

        // Обновляем строку статистики в заголовке редактора G-кода
        if (this.ui?.['gcode-lines']) {
            this.ui['gcode-lines'].textContent = `${count} строк`;
            //this.ui['gcode-lines'].textContent = `${count} строк | ~${bufTotal} (G0: ~${bufRapid})`;
            this.ui['gcode-lines'].title =
                `С учётом буфера (${this.plannerBlocks} кадров / ${this.rxBufferSize + 1} Б): ~${bufTotal}\n` +
                `• Рабочий ход (G1/G2/G3): ~${this.formatDuration(estBuffer.workSeconds)} (${(estBuffer.totalDistance - estBuffer.rapidDistance).toFixed(1)} мм)\n` +
                `• Переходы (G0): ~${bufRapid} (${estBuffer.rapidDistance.toFixed(1)} мм)\n` +
                `Без ограничения буфера (идеально): ~${idealTotal}`;
        }


        this.viewer3d?.updateFromGcode(
            raw,
            {
                mode: this.mode,
                axisCount: this.axisCount,
                fourthLetter: this.getFourthAxisLetter(),
                foamSpanX: this.foamSpanX,
                mirrorFoamX: this.mirrorFoamX
            },
            false,
            (bounds) => this.updateGcodeBoundsUI(bounds)
        );


        // В конце updateGcodeStatsUI() после updateFromGcode(...):
        if (!this.isStreaming && !this._waitingMotionFinish && !this.isPausedWithJog) {
            const row = this.gcodeEditor?.getCursorPosition?.()?.row ?? 0;
            this.viewer3d?.setProgressLine(row, true);
        }


        this.viewer3d?.updateToolPosition(
            this.wpos,
            this.mode,
            this.axisCount,
            this.foamSpanX,
            this.mirrorFoamX
        );

    }

    validateGcodeFeed(queueItems) {
        let currentFeed = 0;
        let motionMode = 0;

        for (const item of queueItems) {
            const upper = item.text.toUpperCase();
            if (upper.startsWith('$')) continue;

            const tokens = upper.match(/[A-Z][+-]?\d*\.?\d+/g);
            if (!tokens) continue;

            let lineHasFeed = false;
            let lineFeedVal = currentFeed;
            let hasCoordMove = false;
            let isProbe = false;

            for (const tok of tokens) {
                const letter = tok[0];
                const val = parseFloat(tok.slice(1));
                if (Number.isNaN(val)) continue;

                if (letter === 'G') {
                    const g = Math.round(val * 10) / 10;
                    if (g === 0 || g === 1 || g === 2 || g === 3) {
                        motionMode = g;
                    } else if (g === 38.2 || g === 38.3 || g === 38.4 || g === 38.5) {
                        isProbe = true;
                    }
                } else if (letter === 'F') {
                    lineHasFeed = true;
                    lineFeedVal = val;
                } else if ('XYZABCUVW'.includes(letter)) {
                    hasCoordMove = true;
                }
            }

            if (lineHasFeed && lineFeedVal <= 0) {
                return {
                    valid: false,
                    errorLine: item.rowIndex + 1,
                    errorText: item.text,
                    reason: `Указана нулевая или отрицательная подача (F${lineFeedVal})`
                };
            }

            if (lineHasFeed) {
                currentFeed = lineFeedVal;
            }

            const requiresFeed = isProbe || (hasCoordMove && (motionMode === 1 || motionMode === 2 || motionMode === 3));
            if (requiresFeed && currentFeed <= 0) {
                return {
                    valid: false,
                    errorLine: item.rowIndex + 1,
                    errorText: item.text,
                    reason: 'Не задана скорость подачи (F) перед рабочим перемещением'
                };
            }
        }

        return {valid: true};
    }

    validateGcodeProgram(queueItems, rulesConfig = {}) {
        const baseRules = this.preflightRules || {
            feed: {enabled: true, critical: true},
            bounds: {enabled: true, critical: true},
            axes: {enabled: true, critical: true},
            arcs: {enabled: true, critical: true},
            syntax: {enabled: true, critical: true},
            units: {enabled: true, critical: false},
            spindle: {enabled: true, critical: false}
        };

        const rules = {};
        const hasCustomKeys = rulesConfig && Object.keys(rulesConfig).length > 0;
        for (const [key, def] of Object.entries(baseRules)) {
            if (!hasCustomKeys) {
                rules[key] = {...def};
            } else if (rulesConfig[key]) {
                rules[key] = {
                    enabled: rulesConfig[key].enabled !== false,
                    critical: Boolean(rulesConfig[key].critical ?? def.critical)
                };
            } else {
                rules[key] = {enabled: false, critical: false};
            }
        }

        const errors = [];
        const warnings = [];
        const reportIssue = (ruleKey, line, text, message) => {
            const rule = rules[ruleKey];
            if (!rule || !rule.enabled) return;
            const entry = {line, text, code: ruleKey, message};
            if (rule.critical) errors.push(entry);
            else warnings.push(entry);
        };

        const cfg = this.machine;
        const hasCfg = Object.keys(cfg?.raw || {}).length > 0;
        const fourthLetter = this.getFourthAxisLetter().toUpperCase();
        const homingDirMask = hasCfg ? Number(cfg.raw[23] ?? 0) : 0;
        const hasHomingOrSoftLimits = hasCfg && (Boolean(cfg.system?.homing) || Boolean(cfg.system?.softLimits));

        const startWpos = {x: this.wpos.x || 0, y: this.wpos.y || 0, z: this.wpos.z || 0, a: this.wpos.a || 0};
        const axisLimits = {};
        const axisBitMap = {x: 1, y: 2, z: 4, a: 8};

        for (const ax of ['x', 'y', 'z', 'a']) {
            const travel = hasCfg ? Number(cfg.maxTravel[ax] || 0) : 0;
            if (travel > 0) {
                const isPos = Boolean(homingDirMask & axisBitMap[ax]) || this.mpos[ax] > 0.5;
                axisLimits[ax] = isPos ? {min: -0.05, max: travel + 0.05} : {min: -travel - 0.05, max: 0.05};
            } else {
                axisLimits[ax] = null;
            }
        }

        const state = {
            wpos: {...startWpos},
            wco: {
                x: (this.mpos.x || 0) - startWpos.x,
                y: (this.mpos.y || 0) - startWpos.y,
                z: (this.mpos.z || 0) - startWpos.z,
                a: (this.mpos.a || 0) - startWpos.a
            },
            wposMin: {...startWpos},
            wposMax: {...startWpos},
            motionMode: 0,
            isRelative: false,
            unitScale: 1.0,
            currentFeed: 0,
            plane: 'G17',
            hasSpindleOn: false,
            maxSFound: 0,
            hasCfg,
            hasHomingOrSoftLimits,
            fourthLetter,
            axisLimits
        };

        for (const item of queueItems) {
            this._validateSingleGcodeLine(item, state, reportIssue);
        }

        if (hasCfg && !hasHomingOrSoftLimits) {
            const axesToCheck = this.axisCount >= 4 ? ['x', 'y', 'z', 'a'] : ['x', 'y', 'z'];
            for (const ax of axesToCheck) {
                const travel = Number(cfg.maxTravel[ax] || 0);
                const span = state.wposMax[ax] - state.wposMin[ax];
                if (travel > 0 && span > travel + 0.05) {
                    const label = ax === 'a' ? fourthLetter : ax.toUpperCase();
                    reportIssue('bounds', 1, '', `Размах траектории по оси ${label} (${span.toFixed(1)} мм) превышает поле станка (${travel.toFixed(1)} мм)`);
                }
            }
        }

        if (state.maxSFound > 0 && !state.hasSpindleOn) {
            reportIssue('spindle', 1, '', 'В программе задана мощность S, но отсутствует команда включения M3 или M4');
        }

        return {valid: errors.length === 0, errors, warnings};
    }

    _validateSingleGcodeLine(item, state, reportIssue) {
        const lineNum = item.rowIndex + 1;
        const text = item.text;
        const upper = text.toUpperCase();

        if (text.length > 80) {
            reportIssue('syntax', lineNum, text, `Длина строки (${text.length} симв.) превышает лимит GRBL (80 симв., error:14)`);
        }
        if (/[А-ЯЁ]/i.test(text)) {
            reportIssue('syntax', lineNum, text, `Обнаружены русские буквы (кириллица) вместо латиницы -> "${text}"`);
        }
        if (/(?:^|\s)[A-Z](?:\s|$)/i.test(upper)) {
            reportIssue('syntax', lineNum, text, `Буква команды без числового значения (error:20) -> "${text}"`);
        }
        if (/(?:^|\s)[+-]?\d+(?:\.\d+)?(?:\s|$)/.test(upper)) {
            reportIssue('syntax', lineNum, text, `Число без указания буквы оси или команды (error:20) -> "${text}"`);
        }

        if (upper.startsWith('$')) return;
        const tokens = upper.match(/[A-Z][+-]?\d*\.?\d+/g);
        if (!tokens) return;

        const unsupportedG = new Set([41, 42, 73, 76, 81, 82, 83, 84, 85, 86, 87, 88, 89]);
        let target = {...state.wpos};
        let iOff = 0, jOff = 0, kOff = 0, rVal = null;
        let hasCoordMove = false, isProbe = false, lineHasFeed = false;
        let lineFeedVal = state.currentFeed;

        for (const tok of tokens) {
            const letter = tok[0];
            const val = parseFloat(tok.slice(1));
            if (Number.isNaN(val)) continue;

            if (letter === 'G') {
                const g = Math.round(val * 10) / 10;

                if (Math.trunc(g) === 59) {
                    reportIssue(
                        'syntax',
                        lineNum,
                        text,
                        `Обнаружена запрещённая команда G${g}: система координат G59 зарезервирована для хранения габаритов станка`
                    );
                }

                if (unsupportedG.has(Math.trunc(g))) {
                    reportIssue('syntax', lineNum, text, `Неподдерживаемый цикл или команда G${g} (error:20)`);
                }


                if (g === 0 || g === 1 || g === 2 || g === 3) state.motionMode = g;
                else if (g === 17 || g === 18 || g === 19) state.plane = `G${g}`;
                else if (g === 20) {
                    state.unitScale = 25.4;
                    reportIssue('units', lineNum, text, 'Включены дюймовые единицы измерения (G20) — координаты ×25.4');
                } else if (g === 21) state.unitScale = 1.0;
                else if (g === 38.2 || g === 38.3 || g === 38.4 || g === 38.5) isProbe = true;
                else if (g === 90) state.isRelative = false;
                else if (g === 91) state.isRelative = true;


            } else if (letter === 'M') {
                const m = Math.trunc(val);
                if (m === 3 || m === 4) state.hasSpindleOn = true;
                if (m === 6 && this.axisCount < 4) {
                    reportIssue('syntax', lineNum, text, 'Обнаружена команда смены инструмента M6');
                }
            } else if (letter === 'F') {
                lineHasFeed = true;
                lineFeedVal = val * state.unitScale;
            } else if (letter === 'S') {
                if (val > state.maxSFound) state.maxSFound = val;
                if (this.maxPowerS > 0 && val > this.maxPowerS) {
                    reportIssue('spindle', lineNum, text, `Мощность S${val} превышает максимум ($30=${this.maxPowerS})`);
                }
            } else if (letter === 'X') {
                target.x = state.isRelative ? state.wpos.x + val * state.unitScale : val * state.unitScale;
                hasCoordMove = true;
            } else if (letter === 'Y') {
                target.y = state.isRelative ? state.wpos.y + val * state.unitScale : val * state.unitScale;
                hasCoordMove = true;
            } else if (letter === 'Z') {
                target.z = state.isRelative ? state.wpos.z + val * state.unitScale : val * state.unitScale;
                hasCoordMove = true;
            } else if ('ABCUVW'.includes(letter)) {
                if (this.axisCount < 4) {
                    reportIssue('axes', lineNum, text, `Используется ось ${letter}, но подключён 3-осевой контроллер`);
                } else if (letter !== state.fourthLetter) {
                    reportIssue('axes', lineNum, text, `Буква 4-й оси в коде (${letter}) не совпадает с осью контроллера (${state.fourthLetter})`);
                }
                target.a = state.isRelative ? state.wpos.a + val * state.unitScale : val * state.unitScale;
                hasCoordMove = true;
            } else if (letter === 'I') iOff = val * state.unitScale;
            else if (letter === 'J') jOff = val * state.unitScale;
            else if (letter === 'K') kOff = val * state.unitScale;
            else if (letter === 'R') rVal = val * state.unitScale;
        }

        if (lineHasFeed && lineFeedVal <= 0) {
            reportIssue('feed', lineNum, text, `Нулевая или отрицательная скорость подачи F${lineFeedVal} (error:22)`);
        }
        if (lineHasFeed) state.currentFeed = lineFeedVal;

        const needsFeed = isProbe || (hasCoordMove && [1, 2, 3].includes(state.motionMode));
        if (needsFeed && state.currentFeed <= 0) {
            reportIssue('feed', lineNum, text, 'Не задана скорость подачи (F) перед рабочим перемещением (error:22)');
        }

        if (hasCoordMove && (state.motionMode === 2 || state.motionMode === 3) && rVal === null) {
            const dx = target.x - state.wpos.x, dy = target.y - state.wpos.y, dz = target.z - state.wpos.z;
            let p1 = dx, p2 = dy, c1 = iOff, c2 = jOff;
            if (state.plane === 'G18') {
                p1 = dz;
                p2 = dx;
                c1 = kOff;
                c2 = iOff;
            } else if (state.plane === 'G19') {
                p1 = dy;
                p2 = dz;
                c1 = jOff;
                c2 = kOff;
            }

            const rStart = Math.hypot(c1, c2);
            const rEnd = Math.hypot(p1 - c1, p2 - c2);
            if (rStart < 1e-5 || Math.abs(rStart - rEnd) > 0.05) {
                reportIssue('arcs', lineNum, text, `Некорректная дуга G${state.motionMode}: радиусы ${rStart.toFixed(3)} и ${rEnd.toFixed(3)} мм (error:33)`);
            }
        }

        if (hasCoordMove) {
            const axes = this.axisCount >= 4 ? ['x', 'y', 'z', 'a'] : ['x', 'y', 'z'];
            for (const ax of axes) {
                if (target[ax] < state.wposMin[ax]) state.wposMin[ax] = target[ax];
                if (target[ax] > state.wposMax[ax]) state.wposMax[ax] = target[ax];

                if (state.hasHomingOrSoftLimits && state.axisLimits[ax]) {
                    const lim = state.axisLimits[ax];
                    const mposVal = target[ax] + state.wco[ax];
                    if (mposVal < lim.min || mposVal > lim.max) {
                        const label = ax === 'a' ? state.fourthLetter : ax.toUpperCase();
                        reportIssue('bounds', lineNum, text, `Выход за пределы станка по оси ${label}: MPos=${mposVal.toFixed(2)} мм (${lim.min.toFixed(1)}..${lim.max.toFixed(1)})`);
                    }
                }
            }
            state.wpos = {...target};
        }
    }

    playAlertTone(type = 'error') {
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;

            if (!this._audioCtx) {
                this._audioCtx = new AudioCtx();
            }
            if (this._audioCtx.state === 'suspended') {
                this._audioCtx.resume();
            }

            const now = this._audioCtx.currentTime;

            const playBeep = (freq, startOffset, duration) => {
                const osc = this._audioCtx.createOscillator();
                const gain = this._audioCtx.createGain();

                osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(freq, now + startOffset);

                gain.gain.setValueAtTime(0.18, now + startOffset);
                gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);

                osc.connect(gain);
                gain.connect(this._audioCtx.destination);

                osc.start(now + startOffset);
                osc.stop(now + startOffset + duration);
            };

            if (type === 'error') {
                playBeep(880, 0, 0.14);
                playBeep(660, 0.17, 0.22);
            } else if (type === 'warn') {
                playBeep(580, 0, 0.15);
            } else if (type === 'done') {
                playBeep(523, 0, 0.12);
                playBeep(784, 0.14, 0.20);
            }
        } catch {
            // Игнорируем, если аудио заблокировано политикой браузера
        }
    }

    updateHomingUI() {
        if (!this.ui?.['btn-home']) return;
        const homingEnabled = Boolean(this.machine?.system?.homing);
        this.ui['btn-home'].disabled = !homingEnabled;
        this.ui['btn-home'].title = homingEnabled
            ? 'Поиск домашнего положения ($H)'
            : 'Поиск дома отключён в настройках контроллера ($22=0)';
    }

    startJobTimer() {
        this.stopJobTimer();
        this._jobStartTime = Date.now();
        this._jobPausedAt = null;
        this._jobAccumulatedPauseMs = 0;

        this._updateJobTimerUI();
        this._jobTimerInterval = setInterval(() => this._updateJobTimerUI(), 50);
    }

    pauseJobTimer() {
        if (this._jobStartTime && !this._jobPausedAt) {
            this._jobPausedAt = Date.now();
            this._updateJobTimerUI();
        }
    }

    resumeJobTimer() {
        if (this._jobPausedAt) {
            this._jobAccumulatedPauseMs += Date.now() - this._jobPausedAt;
            this._jobPausedAt = null;
            this._updateJobTimerUI();
        }
    }

    stopJobTimer(resetValues = false) {
        if (this._jobTimerInterval) {
            clearInterval(this._jobTimerInterval);
            this._jobTimerInterval = null;
        }

        if (resetValues) {
            this._jobStartTime = null;
            this._jobPausedAt = null;
            this._jobAccumulatedPauseMs = 0;
            if (this.ui?.['time-elapsed']) this.ui['time-elapsed'].textContent = '00:00';
            if (this.ui?.['time-remaining']) {
                this.ui['time-remaining'].textContent = this.formatDuration(this._estimatedTotalSec);
            }
        } else if (this._jobStartTime) {
            // Финальное обновление при завершении (остаток = 00:00)
            this._updateJobTimerUI(true);
        }
    }

    _updateJobTimerUI(isFinished = false) {
        if (!this._jobStartTime) return;

        const now = this._jobPausedAt || Date.now();
        const elapsedSec = Math.max(0, (now - this._jobStartTime - this._jobAccumulatedPauseMs) / 1000);

        if (this.ui?.['time-elapsed']) {
            this.ui['time-elapsed'].textContent = this.formatDuration(elapsedSec);
        }

        if (this.ui?.['time-remaining']) {
            if (isFinished) {
                this.ui['time-remaining'].textContent = '00:00';
                return;
            }

            // Корректируем остаток с учётом текущей коррекции подачи (Feed Override)
            const feedFactor = (this.overrides?.feed || 100) / 100;
            const rawRemaining = Math.max(0, this._estimatedTotalSec - elapsedSec);
            const adjustedRemaining = feedFactor > 0 ? rawRemaining / feedFactor : rawRemaining;

            this.ui['time-remaining'].textContent = this.formatDuration(adjustedRemaining);
        }
    }

// Новый метод в классе CncController:
    initCenterSplitter() {
        const splitter = this.ui?.['center-splitter'];
        const viewerCard = this.ui?.['viewer-card'] || this.parent.querySelector('.cnc-viewer-card');
        const gcodeCard = this.ui?.['gcode-card'] || this.parent.querySelector('.cnc-gcode-card');
        const col = splitter?.parentElement;

        if (!splitter || !viewerCard || !gcodeCard || !col) return;

        const STORAGE_KEY = 'cnc_center_split_ratio';

        const applyRatio = (ratio) => {
            const clamped = Math.min(0.85, Math.max(0.15, ratio));
            viewerCard.style.flex = `${clamped} 1 0%`;
            gcodeCard.style.flex = `${1 - clamped} 1 0%`;
        };

        // Восстанавливаем сохранённую пропорцию
        const savedRatio = parseFloat(localStorage.getItem(STORAGE_KEY));
        if (Number.isFinite(savedRatio)) {
            applyRatio(savedRatio);
        }

        let isDragging = false;

        splitter.addEventListener('pointerdown', (e) => {
            if (viewerCard.classList.contains('is-collapsed')) return;
            isDragging = true;
            splitter.classList.add('is-dragging');
            splitter.setPointerCapture(e.pointerId);
            document.body.style.userSelect = 'none';
            document.body.style.cursor = 'row-resize';
        });

        splitter.addEventListener('pointermove', (e) => {
            if (!isDragging) return;
            const rect = col.getBoundingClientRect();
            const availableHeight = rect.height - splitter.offsetHeight;
            if (availableHeight <= 0) return;

            const offsetY = e.clientY - rect.top;
            const ratio = offsetY / availableHeight;
            applyRatio(ratio);
        });

        const stopDragging = (e) => {
            if (!isDragging) return;
            isDragging = false;
            splitter.classList.remove('is-dragging');
            if (splitter.hasPointerCapture(e.pointerId)) {
                splitter.releasePointerCapture(e.pointerId);
            }
            document.body.style.userSelect = '';
            document.body.style.cursor = '';

            // Сохраняем текущую долю высоты
            const total = viewerCard.offsetHeight + gcodeCard.offsetHeight;
            if (total > 0) {
                localStorage.setItem(STORAGE_KEY, (viewerCard.offsetHeight / total).toFixed(3));
            }
        };

        splitter.addEventListener('pointerup', stopDragging);
        splitter.addEventListener('pointercancel', stopDragging);

        // Двойной клик по разделителю возвращает пропорцию 50 / 50
        splitter.addEventListener('dblclick', () => {
            if (viewerCard.classList.contains('is-collapsed')) return;
            applyRatio(0.5);
            localStorage.setItem(STORAGE_KEY, '0.500');
        });
    }

    init3DViewer() {
        const container = this.ui?.['three-container'];
        if (!container) return;

        this.viewer3d?.dispose();
        this.viewer3d = new GcodeViewer3D(container);

        this.viewer3d.setFutureOpacity(this.mode === 'printer' ? this.printerFutureOpacity : 1.0);


        // Восстанавливаем сохранённый вид и проекцию 3D-сцены
        const savedPrefs = this.loadWorkspacePreferences();
        if (savedPrefs) {
            if (savedPrefs.viewPreset) {
                this.viewer3d.setViewPreset(savedPrefs.viewPreset);
            }
            if (savedPrefs.projectionMode && this.viewer3d.projectionMode !== savedPrefs.projectionMode) {
                this.viewer3d.setProjection(savedPrefs.projectionMode);
            }
        }

        const syncViewButtonsUI = () => {
            const proj = this.viewer3d?.projectionMode || 'perspective';
            const view = this.viewer3d?.viewPreset || '3d';

            this.ui?.['btn-3d-proj-persp']?.classList.toggle('is-active-view', proj === 'perspective');
            this.ui?.['btn-3d-proj-ortho']?.classList.toggle('is-active-view', proj === 'orthographic');

            this.ui?.['btn-view-3d']?.classList.toggle('is-active-view', view === '3d');
            this.ui?.['btn-view-top']?.classList.toggle('is-active-view', view === 'top');
            this.ui?.['btn-view-front']?.classList.toggle('is-active-view', view === 'front');
            this.ui?.['btn-view-side']?.classList.toggle('is-active-view', view === 'side');
            this.ui?.['btn-view-side-left']?.classList.toggle('is-active-view', view === 'side-left');
        };

        this.on('btn-3d-proj-persp', 'click', () => {
            this.viewer3d?.setProjection('perspective');
            syncViewButtonsUI();
            this.saveWorkspacePreferences();
        });
        this.on('btn-3d-proj-ortho', 'click', () => {
            this.viewer3d?.setProjection('orthographic');
            syncViewButtonsUI();
            this.saveWorkspacePreferences();
        });

        this.on('btn-view-3d', 'click', () => {
            this.viewer3d?.setViewPreset('3d');
            syncViewButtonsUI();
            this.saveWorkspacePreferences();
        });
        this.on('btn-view-top', 'click', () => {
            this.viewer3d?.setViewPreset('top');
            syncViewButtonsUI();
            this.saveWorkspacePreferences();
        });
        this.on('btn-view-front', 'click', () => {
            this.viewer3d?.setViewPreset('front');
            syncViewButtonsUI();
            this.saveWorkspacePreferences();
        });
        this.on('btn-view-side', 'click', () => {
            this.viewer3d?.setViewPreset('side');
            syncViewButtonsUI();
            this.saveWorkspacePreferences();
        });
        this.on('btn-view-side-left', 'click', () => {
            this.viewer3d?.setViewPreset('side-left');
            syncViewButtonsUI();
            this.saveWorkspacePreferences();
        });

        this.on('btn-3d-reset', 'click', () => this.viewer3d?.fitToPath());
        this.on('btn-3d-toggle', 'click', (e) => {
            const card = this.ui?.['viewer-card'] || container.closest('.cnc-viewer-card');
            if (!card) return;
            const collapsed = card.classList.toggle('is-collapsed');
            this.ui?.['center-splitter']?.classList.toggle('is-hidden', collapsed);
            e.target.textContent = collapsed ? 'Развернуть' : 'Свернуть';
        });

        const raw = this.gcodeEditor?.getValue?.() || '';
        if (raw) {
            this.viewer3d.updateFromGcode(
                raw,
                {
                    mode: this.mode,
                    axisCount: this.axisCount,
                    fourthLetter: this.getFourthAxisLetter(),
                    foamSpanX: this.foamSpanX,
                    mirrorFoamX: this.mirrorFoamX
                },
                false,
                (bounds) => {
                    this.updateGcodeBoundsUI(bounds);
                    this.viewer3d.fitToPath();
                }
            );

            this.viewer3d.updateToolPosition(
                this.wpos,
                this.mode,
                this.axisCount,
                this.foamSpanX,
                this.mirrorFoamX
            );
            this.viewer3d.fitToPath();
        }

        syncViewButtonsUI();
    }

    /**
     * Считывает ширину (X), длину (Y) и высоту (Z) пенореза из EEPROM G59 ($#)
     */
    readFoamDimensionsFromG59() {
        if (!this.foamDimensions) {
            this.foamDimensions = {
                width: this.foamSpanX || 500,
                length: 1000,
                height: 500
            };
        }

        if (!this.isConnected) return Promise.resolve(this.foamDimensions);

        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this._onG59Ready = null;
                resolve(this.foamDimensions);
            }, 1000);

            this._onG59Ready = (coords) => {
                clearTimeout(timer);
                this._onG59Ready = null;

                const [gx, gy, gz] = coords;
                let updated = false;

                if (Number.isFinite(gx) && gx > 0) {
                    this.foamDimensions.width = gx;
                    updated = true;
                }
                if (Number.isFinite(gy) && gy > 0) {
                    this.foamDimensions.length = gy;
                    updated = true;
                }
                if (Number.isFinite(gz) && gz > 0) {
                    this.foamDimensions.height = gz;
                    updated = true;
                }

                if (updated) {
                    this.foamSpanX = this.foamDimensions.width;
                    localStorage.setItem('cnc_foam_span_x', String(this.foamSpanX));
                    localStorage.setItem('cnc_foam_dimensions', JSON.stringify(this.foamDimensions));
                    this.appendLog(
                        `[INFO] Габариты пенореза (G59): Ш=${this.foamDimensions.width} × Д=${this.foamDimensions.length} × В=${this.foamDimensions.height} мм`,
                        '#02f6ca'
                    );
                }

                this.updateGcodeStatsUI();
                this.updateDroUI();
                resolve(this.foamDimensions);
            };

            this.sendLine('$#', true);
        });
    }

    /**
     * Записывает ширину (X), длину (Y) и высоту (Z) станка в EEPROM контроллера (G59 -> P6)
     */
    async setFoamDimensions({width, length, height} = {}) {
        const current = this.foamDimensions || {
            width: this.foamSpanX || 500,
            length: 1000,
            height: 500
        };

        const nextW = Number(width);
        const nextL = Number(length);
        const nextH = Number(height);

        const w = Number.isFinite(nextW) && nextW > 0 ? nextW : current.width;
        const l = Number.isFinite(nextL) && nextL > 0 ? nextL : current.length;
        const h = Number.isFinite(nextH) && nextH > 0 ? nextH : current.height;

        this.foamDimensions = {width: w, length: l, height: h};
        this.foamSpanX = w;
        localStorage.setItem('cnc_foam_span_x', String(w));
        localStorage.setItem('cnc_foam_dimensions', JSON.stringify(this.foamDimensions));

        if (this.isConnected) {
            await this.sendLine(`G10 L2 P6 X${w} Y${l} Z${h}`);
            this.appendLog(`[CONFIG] Габариты станка записаны в G59: X${w} Y${l} Z${h}`, '#02f6ca');
        }

        this.updateGcodeStatsUI();
        this.updateDroUI();
        return this.foamDimensions;
    }

    updateGcodeBoundsUI(axisBounds) {
        this._lastAxisBounds = axisBounds;
        const overlay = this.ui?.['gcode-bounds-overlay'];
        if (!overlay) return;

        if (!axisBounds || Object.keys(axisBounds).length === 0) {
            overlay.innerHTML = '';
            return;
        }


        const fmt = (n) => Number(n ?? 0).toFixed(2).padStart(8, ' ');

        const axisRows = Object.entries(axisBounds)
            .map(([axis, {size, min, max}]) =>
                `<div class="cnc-3d-bounds-row">${axis}: ${fmt(size)}, ${fmt(min)}, ${fmt(max)}</div>`
            );

        const dist = this._lastDistanceStats;
        if (dist) {
            axisRows.push(
                `<div class="cnc-3d-bounds-row" style="margin-top: 4px; opacity: 0.9;">G1: ${fmt(dist.work)} мм</div>`,
                `<div class="cnc-3d-bounds-row" style="opacity: 0.9;">G0: ${fmt(dist.rapid)} мм</div>`
            );
        }

        overlay.innerHTML = axisRows.join('');


    }


    isInectraFeedCompEnabled() {
        return localStorage.getItem('cnc_inectra_feed_comp') === 'true';
    }

    updateFeedCompButtonUI() {
        const btn = this.ui?.['btn-gcode-fix-feed'];
        if (!btn) return;
        const enabled = this.isInectraFeedCompEnabled();
        //btn.classList.toggle('cnc-btn-orange', enabled);
        btn.title = enabled
            ? 'Пересчитать подачу F для 4-осевой пенорезки Inectra (автоприменение при открытии файла ВКЛ)'
            : 'Пересчитать подачу F для 4-осевой пенорезки Inectra (ручной запуск; автоприменение в Настройках)';
    }

    /**
     * Пересчитывает скорость подачи F в каждом кадре G1 для 4-осевой пенорезки на Inectra.
     * Стойка 1: X, Y | Стойка 2: Z, 4-я ось (обычно A).
     * @param {boolean} [isAuto=false] Вызвано автоматически при загрузке файла
     */
    /**
     * Пересчитывает подачу F для 4-осевой пенорезки Inectra и сохраняет исходную F в конце строки (; F200).
     * Если в строке уже есть метка ; F<origF>, за базу берётся именно она (защита от двойного пересчёта).
     */
    compensateInectraFeedrate(isAuto = false) {
        if (!this.gcodeEditor) {
            this.appendLog('[WARN] Редактор G-кода не инициализирован.', '#f6be04');
            return;
        }

        const fourthLetter = this.getFourthAxisLetter().toUpperCase();
        const rawText = this.gcodeEditor.getValue();
        const lines = rawText.split(/\r?\n/);

        const pos = {
            X: this.wpos?.x || 0,
            Y: this.wpos?.y || 0,
            Z: this.wpos?.z || 0,
            A: this.wpos?.a || 0
        };

        let currentBaseF = null;
        let isRelative = false;
        let currentMotion = null;
        let modifiedCount = 0;

        const tokenRegex = /([A-Z])([+-]?(?:\d+\.?\d*|\.\d+))/gi;
        // Ищем метку оригинала в конце строки: "; F200" или "; F200.5"
        const origTagRegex = /;\s*F([+-]?(?:\d+\.?\d*|\.\d+))\s*$/i;

        const processedLines = lines.map((line) => {
            // Проверяем, не была ли строка уже обработана ранее (есть ли в конце "; F<origF>")
            const origMatch = line.match(origTagRegex);
            const savedOrigF = origMatch ? parseFloat(origMatch[1]) : null;
            const lineWithoutOrigTag = origMatch ? line.slice(0, origMatch.index).trimEnd() : line;

            // Отделяем исполняемую часть от комментариев (...) и ;...
            const executablePart = lineWithoutOrigTag
                .replace(/\(.*?\)/g, ' ')
                .replace(/;.*$/, '')
                .trim();

            if (!executablePart || executablePart.startsWith('$')) return line;

            const words = {};
            let match;
            tokenRegex.lastIndex = 0;

            while ((match = tokenRegex.exec(executablePart)) !== null) {
                const letter = match[1].toUpperCase();
                const val = parseFloat(match[2]);
                if (Number.isNaN(val)) continue;

                if (letter === 'G') {
                    const g = Math.round(val * 10) / 10;
                    if (g === 90) isRelative = false;
                    else if (g === 91) isRelative = true;
                    else if (g === 0 || g === 1 || g === 2 || g === 3) {
                        currentMotion = g;
                    }
                } else {
                    words[letter] = val;
                }
            }

            if (savedOrigF !== null && Number.isFinite(savedOrigF)) {
                currentBaseF = savedOrigF;
            } else if (words.F !== undefined) {
                currentBaseF = words.F;
            }

            const deltas = {X: 0, Y: 0, Z: 0, A: 0};
            let hasAxisMove = false;

            for (const ax of ['X', 'Y', 'Z']) {
                if (words[ax] !== undefined) {
                    hasAxisMove = true;
                    if (isRelative) {
                        deltas[ax] = words[ax];
                        pos[ax] += words[ax];
                    } else {
                        deltas[ax] = words[ax] - pos[ax];
                        pos[ax] = words[ax];
                    }
                }
            }

            const fourthVal = words[fourthLetter] !== undefined ? words[fourthLetter] : words.A;
            if (fourthVal !== undefined) {
                hasAxisMove = true;
                if (isRelative) {
                    deltas.A = fourthVal;
                    pos.A += fourthVal;
                } else {
                    deltas.A = fourthVal - pos.A;
                    pos.A = fourthVal;
                }
            }

            if (hasAxisMove && currentBaseF !== null && currentBaseF > 0 && currentMotion === 1) {
                const lenPortal1 = Math.hypot(deltas.X, deltas.Y);
                const lenPortal2 = Math.hypot(deltas.Z, deltas.A);
                const maxPortalLen = Math.max(lenPortal1, lenPortal2);

                if (maxPortalLen > 1e-6) {
                    const len4D = Math.hypot(deltas.X, deltas.Y, deltas.Z, deltas.A);
                    const factor = len4D / maxPortalLen;
                    const newF = Number((currentBaseF * factor).toFixed(1));

                    let rebuilt;
                    if (/\bF[+-]?(?:\d+\.?\d*|\.\d+)/i.test(lineWithoutOrigTag)) {
                        rebuilt = lineWithoutOrigTag.replace(/\bF[+-]?(?:\d+\.?\d*|\.\d+)/i, `F${newF}`);
                    } else {
                        const semiIdx = lineWithoutOrigTag.indexOf(';');
                        if (semiIdx !== -1) {
                            const beforeSemi = lineWithoutOrigTag.slice(0, semiIdx).trimEnd();
                            const semiComment = lineWithoutOrigTag.slice(semiIdx);
                            rebuilt = `${beforeSemi} F${newF} ${semiComment}`;
                        } else {
                            rebuilt = `${lineWithoutOrigTag.trimEnd()} F${newF}`;
                        }
                    }

                    // Дописываем в самый конец строки комментарий "; F<оригинальное F>"
                    rebuilt = `${rebuilt.trimEnd()} ; F${currentBaseF}`;

                    if (rebuilt !== line) {
                        modifiedCount++;
                    }
                    return rebuilt;
                }
            }

            return line;
        });

        if (modifiedCount === 0) {
            if (!isAuto) {
                this.appendLog('[F-4D] Кадров G1 с реальным перемещением для пересчёта не найдено.', '#f6be04');
            }
            return;
        }

        const cursorPos = this.gcodeEditor.getCursorPosition();
        this.gcodeEditor.session.setValue(processedLines.join('\n'));
        this.gcodeEditor.moveCursorToPosition(cursorPos);
        this.gcodeEditor.clearSelection();

        this.appendLog(
            `[F-4D] ${isAuto ? 'Автопересчёт' : 'Пересчёт'} подачи выполнен: обновлено кадров — ${modifiedCount} (оригинал в "; F...").`,
            '#25fa70'
        );
    }

    /**
     * Сбрасывает пересчитанные подачи F обратно к оригинальным значениям из комментариев "; F<origF>"
     * и убирает лишние F там, где в оригинале F не менялось.
     */
    resetInectraFeedrate() {
        if (!this.gcodeEditor) {
            this.appendLog('[WARN] Редактор G-кода не инициализирован.', '#f6be04');
            return;
        }

        const rawText = this.gcodeEditor.getValue();
        const lines = rawText.split(/\r?\n/);
        const origTagRegex = /\s*;\s*F([+-]?(?:\d+\.?\d*|\.\d+))\s*$/i;

        let lastModalF = null;
        let restoredCount = 0;

        const restoredLines = lines.map((line) => {
            const origMatch = line.match(origTagRegex);

            if (!origMatch) {
                const clean = line.replace(/\(.*?\)/g, ' ').replace(/;.*$/, '');
                const fMatch = clean.match(/\bF([+-]?(?:\d+\.?\d*|\.\d+))/i);
                if (fMatch) {
                    lastModalF = parseFloat(fMatch[1]);
                }
                return line;
            }

            const origF = parseFloat(origMatch[1]);
            // Удаляем хвост "; F<origF>"
            let baseLine = line.slice(0, origMatch.index).trimEnd();

            if (lastModalF === origF) {
                baseLine = baseLine
                    .replace(/\s*\bF[+-]?(?:\d+\.?\d*|\.\d+)\b/i, '')
                    .replace(/\s{2,}/g, ' ')
                    .trimEnd();
            } else {
                if (/\bF[+-]?(?:\d+\.?\d*|\.\d+)/i.test(baseLine)) {
                    baseLine = baseLine.replace(/\bF[+-]?(?:\d+\.?\d*|\.\d+)/i, `F${origF}`);
                } else {
                    baseLine = `${baseLine} F${origF}`;
                }
                lastModalF = origF;
            }

            restoredCount++;
            return baseLine;
        });

        if (restoredCount === 0) {
            this.appendLog('[F-Сброс] Меток исходной подачи ("; F...") в программе не найдено.', '#f6be04');
            return;
        }

        const cursorPos = this.gcodeEditor.getCursorPosition();
        this.gcodeEditor.session.setValue(restoredLines.join('\n'));
        this.gcodeEditor.moveCursorToPosition(cursorPos);
        this.gcodeEditor.clearSelection();

        this.appendLog(`[F-Сброс] Восстановлена исходная подача F в ${restoredCount} строках.`, '#25fa70');
    }

    isRememberViewModeEnabled() {
        return localStorage.getItem('cnc_remember_view_mode') !== 'false';
    }

    loadWorkspacePreferences() {
        if (!this.isRememberViewModeEnabled()) return null;
        try {
            return JSON.parse(localStorage.getItem('cnc_workspace_prefs')) || null;
        } catch {
            return null;
        }
    }

    saveWorkspacePreferences() {
        if (!this.isRememberViewModeEnabled()) return;
        const prefs = {
            mode: this.mode,
            mirrorFoamX: Boolean(this.mirrorFoamX),
            viewPreset: this.viewer3d?.viewPreset || '3d',
            projectionMode: this.viewer3d?.projectionMode || 'perspective'
        };
        localStorage.setItem('cnc_workspace_prefs', JSON.stringify(prefs));
    }

    clearWorkspacePreferences() {
        localStorage.removeItem('cnc_workspace_prefs');
    }

    async cancelGcodeStream() {
        const upperState = (this.state || '').toUpperCase();
        const hasActiveJob = this.isStreaming
            || this._waitingMotionFinish
            || this.isPausedWithJog
            || upperState.startsWith('HOLD')
            || upperState.startsWith('RUN');

        if (!hasActiveJob && !this.isEmergencyJog) {
            this.appendLog('[WARN] Нет активной или приостановленной программы для сброса.', '#f6be04');
            return;
        }

        // 1. Очищаем очередь кадров, таймер и состояние паузы на стороне JS
        this.resetStreamState();
        if (this.isEmergencyJog) {
            this.exitEmergencyJogMode();
        }
        this.clearEditorHighlights();
        this.updateProgressUI(0, 0);

        if (!this.isConnected) {
            this.appendLog('[RESET] Выполнение программы сброшено (офлайн).', '#f6be04');
            return;
        }

        // 2. Выключаем накал струны / лазер / шпиндель
        await this.sendLine('M5', true);

        // 3. Если станок ещё движется (не в HOLD) — сначала плавно тормозим, чтобы не потерять шаги
        if (!upperState.startsWith('HOLD') && upperState !== 'IDLE') {
            await this.sendRealtimeChar('!');
            await this._waitForHoldComplete(2000);
        }

        // 4. Мягкий сброс контроллера (0x18) очищает буфер планировщика GRBL, сохраняя WPos/WCO
        await this.sendRealtimeByte(0x18);
        await this._waitForFreshStatusAfterReset(500);

        // Если после сброса появился ALARM (например, при прерывании движения) — снимаем блокировку
        if ((this.state || '').toUpperCase().startsWith('ALARM')) {
            await this.sendLine('$X', true);
            await this._waitForFreshStatusAfterReset(300);
        }

        this.appendLog('[RESET] Программа остановлена, буфер контроллера очищен. Рабочие координаты (WPos) сохранены.', '#f6be04');
    }

    _buildStreamSegmentMap(queueItems) {
        const fourthLetter = this.getFourthAxisLetter().toUpperCase();
        let pos = {
            x: this.wpos.x || 0,
            y: this.wpos.y || 0,
            z: this.wpos.z || 0,
            a: this.wpos.a || 0
        };
        let motionMode = 0;
        let plane = 'G17';
        let isRelative = false;
        let unitScale = 1.0;

        this._streamSegments = [];
        this._ackedMaxRowIndex = -1;
        this._lastHighlightedRow = -1;

        for (const item of queueItems) {
            const upper = item.text.toUpperCase();
            if (upper.startsWith('$')) continue;

            const tokens = upper.match(/[A-Z][+-]?\d*\.?\d+/g);
            if (!tokens) continue;

            const start = {...pos};
            const end = {...pos};
            let iOff = 0, jOff = 0, kOff = 0, rVal = null;
            let hasMove = false;

            for (const tok of tokens) {
                const letter = tok[0];
                const val = parseFloat(tok.slice(1));
                if (Number.isNaN(val)) continue;

                if (letter === 'G') {
                    const g = Math.round(val * 10) / 10;
                    if (g === 0 || g === 1 || g === 2 || g === 3) motionMode = g;
                    else if (g === 17 || g === 18 || g === 19) plane = `G${g}`;
                    else if (g === 20) unitScale = 25.4;
                    else if (g === 21) unitScale = 1.0;
                    else if (g === 90) isRelative = false;
                    else if (g === 91) isRelative = true;
                } else if (letter === 'X') {
                    end.x = isRelative ? pos.x + val * unitScale : val * unitScale;
                    hasMove = true;
                } else if (letter === 'Y') {
                    end.y = isRelative ? pos.y + val * unitScale : val * unitScale;
                    hasMove = true;
                } else if (letter === 'Z') {
                    end.z = isRelative ? pos.z + val * unitScale : val * unitScale;
                    hasMove = true;
                } else if (letter === fourthLetter || letter === 'A') {
                    end.a = isRelative ? pos.a + val * unitScale : val * unitScale;
                    hasMove = true;
                } else if (letter === 'I') iOff = val * unitScale;
                else if (letter === 'J') jOff = val * unitScale;
                else if (letter === 'K') kOff = val * unitScale;
                else if (letter === 'R') rVal = val * unitScale;
            }

            if (!hasMove) continue;

            // Круговая / винтовая интерполяция (G2 / G3) -> разбиваем дугу на хорды
            if (motionMode === 2 || motionMode === 3) {
                const axisMap = plane === 'G18'
                    ? {a1: 'z', a2: 'x', lin: 'y', c1: kOff, c2: iOff}
                    : plane === 'G19'
                        ? {a1: 'y', a2: 'z', lin: 'x', c1: jOff, c2: kOff}
                        : {a1: 'x', a2: 'y', lin: 'z', c1: iOff, c2: jOff};

                const s1 = start[axisMap.a1], s2 = start[axisMap.a2];
                const e1 = end[axisMap.a1], e2 = end[axisMap.a2];
                let center1 = s1 + axisMap.c1;
                let center2 = s2 + axisMap.c2;
                let radius = 0;

                if (rVal !== null) {
                    const d1 = e1 - s1;
                    const d2 = e2 - s2;
                    const chord = Math.hypot(d1, d2);
                    radius = Math.abs(rVal);
                    if (chord > 1e-6 && radius >= chord * 0.5) {
                        const h = Math.sqrt(Math.max(0, radius * radius - (chord * 0.5) ** 2));
                        const mid1 = (s1 + e1) * 0.5;
                        const mid2 = (s2 + e2) * 0.5;
                        const nx = -d2 / chord;
                        const ny = d1 / chord;
                        // Выбор знака центра дуги в зависимости от G2/G3 и знака R
                        const sign = ((motionMode === 2) !== (rVal < 0)) ? -1 : 1;
                        center1 = mid1 + sign * h * nx;
                        center2 = mid2 + sign * h * ny;
                    }
                } else {
                    radius = Math.hypot(axisMap.c1, axisMap.c2);
                }

                if (radius > 1e-5) {
                    const startAngle = Math.atan2(s2 - center2, s1 - center1);
                    const endAngle = Math.atan2(e2 - center2, e1 - center1);
                    const TAU = 2 * Math.PI;

                    let sweep = (motionMode === 2 ? (startAngle - endAngle) : (endAngle - startAngle)) % TAU;
                    if (sweep < 0) sweep += TAU;
                    if (sweep <= 1e-6 || TAU - sweep <= 1e-6) {
                        sweep = TAU;
                    }

                    // Шаг дискретизации ~1 мм или минимум 16 сегментов на дугу
                    const arcLen = radius * sweep;
                    const steps = Math.max(16, Math.min(256, Math.ceil(arcLen / 1.0)));

                    let prevPt = {...start};
                    for (let s = 1; s <= steps; s++) {
                        const t = s / steps;
                        const ang = motionMode === 2 ? (startAngle - sweep * t) : (startAngle + sweep * t);
                        const nextPt = {
                            x: start.x + (end.x - start.x) * t,
                            y: start.y + (end.y - start.y) * t,
                            z: start.z + (end.z - start.z) * t,
                            a: start.a + (end.a - start.a) * t
                        };
                        nextPt[axisMap.a1] = center1 + radius * Math.cos(ang);
                        nextPt[axisMap.a2] = center2 + radius * Math.sin(ang);

                        this._streamSegments.push({
                            rowIndex: item.rowIndex,
                            start: prevPt,
                            end: nextPt
                        });
                        prevPt = nextPt;
                    }

                    pos = {...end};
                    continue;
                }
            }

            // Линейное перемещение (G0 / G1)
            this._streamSegments.push({
                rowIndex: item.rowIndex,
                start,
                end
            });
            pos = {...end};
        }
    }

    _syncActiveRowWithWpos() {
        if (!this._streamSegments || this._streamSegments.length === 0) return;

        const p = this.wpos;
        const is4Axis = this.axisCount >= 4;

        let bestRow = -1;
        let bestDistSq = Infinity;

        // Ищем ближайший отрезок только среди кадров, которые уже приняты контроллером (<= _ackedMaxRowIndex)
        for (let i = 0; i < this._streamSegments.length; i++) {
            const seg = this._streamSegments[i];
            if (this._ackedMaxRowIndex >= 0 && seg.rowIndex > this._ackedMaxRowIndex) break;

            const vx = seg.end.x - seg.start.x;
            const vy = seg.end.y - seg.start.y;
            const vz = seg.end.z - seg.start.z;
            const va = is4Axis ? (seg.end.a - seg.start.a) : 0;

            const wx = p.x - seg.start.x;
            const wy = p.y - seg.start.y;
            const wz = p.z - seg.start.z;
            const wa = is4Axis ? (p.a - seg.start.a) : 0;

            const lenSq = vx * vx + vy * vy + vz * vz + va * va;
            let t = lenSq > 1e-8 ? (wx * vx + wy * vy + wz * vz + wa * va) / lenSq : 0;
            t = Math.max(0, Math.min(1, t));

            const dx = wx - t * vx;
            const dy = wy - t * vy;
            const dz = wz - t * vz;
            const da = wa - t * va;
            const distSq = dx * dx + dy * dy + dz * dz + da * da;

            // При равном расстоянии (стык отрезков) выбираем более поздний кадр
            if (distSq <= bestDistSq + 1e-4) {
                bestDistSq = distSq;
                bestRow = seg.rowIndex;
            }
        }

        if (bestRow !== -1 && bestRow !== this._lastHighlightedRow) {
            this._lastHighlightedRow = bestRow;
            this.highlightEditorLine(bestRow);
        }
    }

    setPrinterFutureOpacity(opacity) {
        const clamped = Math.max(0, Math.min(1, Number(opacity)));
        this.printerFutureOpacity = clamped;
        localStorage.setItem('cnc_printer_future_opacity', String(clamped));

        const pct = Math.round(clamped * 100);
        if (this.ui?.['rng-future-opacity']) this.ui['rng-future-opacity'].value = String(pct);
        if (this.ui?.['lbl-future-opacity']) this.ui['lbl-future-opacity'].textContent = `${pct}%`;

        this.viewer3d?.setFutureOpacity(this.mode === 'printer' ? clamped : 1.0);
    }

    _syncLineSliderBounds(activeRow = null) {
        const rng = this.ui?.['rng-gcode-line'];
        const lbl = this.ui?.['lbl-gcode-line'];
        if (!rng) return;

        const total = Math.max(1, this.gcodeEditor?.session?.getLength?.() || 1);
        const row = activeRow !== null
            ? activeRow
            : (this.gcodeEditor?.getCursorPosition?.()?.row ?? 0);
        const current = Math.min(total, Math.max(1, row + 1));

        rng.max = String(total);
        rng.value = String(current);
        rng.disabled = Boolean(this.isStreaming || this._waitingMotionFinish);

        if (lbl) {
            lbl.textContent = `${current} / ${total}`;
        }
    }


}
