// js/CNC/ConfigPanel.js

const UI_THEME_STORAGE_KEY = 'cnc_ui_theme';
const INECTRA_FEED_COMP_KEY = 'cnc_inectra_feed_comp';
const AXIS_SWAP_STORAGE_KEY = 'cnc_axis_swap_rules';
const AVAILABLE_AXES = ['X', 'Y', 'Z', 'A', 'B', 'C', 'U', 'V', 'W'];
const EDITOR_FONT_SIZE_KEY = 'cnc_editor_font_size';
const REMEMBER_VIEW_MODE_KEY = 'cnc_remember_view_mode';

const DEFAULT_SWAP_RULES = [
    { enabled: true,  from: 'U', to: 'A' },
    { enabled: true,  from: 'V', to: 'Z' },
    { enabled: false, from: 'X', to: 'Y' },
    { enabled: false, from: 'Z', to: 'A' }
];


const GRBL_PARAM_DESCRIPTIONS = {
    0: 'Время длительности шагового импульса, мкс',
    1: 'Задержка отключения двигателей, мс',
    2: 'Инверсия сигнала шагового импульса (маска: X=1, Y=2, Z=4, A=8)',
    3: 'Инверсия направления шагового двигателя DIR (маска: X=1, Y=2, Z=4, A=8)',
    4: 'Инверсия сигнала включения драйверов Step Enable (для Inectra = 7)',
    5: 'Инверсия сигналов концевых датчиков (маска: X=1, Y=2, Z=4, A=8)',
    6: 'Инверсия сигнала датчика высоты инструмента (Z-щуп)',
    10: 'Настройка статусных репортов (рек. 511)',
    11: 'Отклонение на стыках (Junction deviation), мм',
    12: 'Отклонение от дуги (Arc tolerance), мм',
    13: 'Отчёт координат в дюймах (0 = мм, 1 = дюймы)',
    14: 'Инверсия сигналов управления (маска: RST=1, HOLD=2, STRT=4, DOOR=8)',
    15: 'Инверсия сигналов охлаждения (Flood=1, Mist=2)',
    16: 'Инверсия сигналов шпинделя (Enable=1, Dir=2, PWM=4)',
    17: 'Подтяжка сигналов управления отключена (маска)',
    18: 'Подтяжка сигналов концевых датчиков отключена (маска)',
    19: 'Подтяжка сигнала Z-щупа отключена (0/1)',
    20: 'Включение программных лимитов (Soft limits, 0/1)',
    21: 'Включение жёстких границ по концевикам (Hard limits, 0/1)',
    22: 'Поиск домашнего положения (Homing cycle, маска)',
    23: 'Инверсия направления поиска дома (маска: X=1, Y=2, Z=4, A=8)',
    26: 'Подавление дребезга при поиске дома, мс',
    28: 'Расстояние втягивания в цикле сверления G73, мм',
    29: 'Задержка шагового импульса, мкс',
    30: 'Максимальная скорость вращения шпинделя / ШИМ, об/мин',
    31: 'Минимальная скорость вращения шпинделя / ШИМ, об/мин',
    32: 'Режим работы (0=фрезер APWM 0-10В, 1=лазер DPWM 5В, 2=токарный, 3=нож)',
    33: 'Частота ШИМ-сигнала шпинделя/лазера, Гц',
    34: 'Уровень ШИМ при выключенном шпинделе, %',
    35: 'Минимальный уровень ШИМ-сигнала, %',
    36: 'Максимальный уровень ШИМ-сигнала, %',
    37: 'Удержание двигателей включёнными (маска: X=1, Y=2, Z=4; рек. 7)',
    39: 'Разрешить устаревшие команды реального времени (0/1)',
    40: 'Ограничить команды ручного перемещения (Jog) по лимитам (0/1)',
    41: 'Разрешить цикл парковки (0/1)',
    42: 'Ось для выполнения парковки (0=X, 1=Y, 2=Z)',
    43: 'Количество циклов поиска домашнего положения (1–128)',
    44: 'Первая ось при поиске дома (маска: X=1, Y=2, Z=4, A=8)',
    45: 'Вторая ось при поиске дома (маска: X=1, Y=2, Z=4, A=8)',
    46: 'Третья ось при поиске дома (маска: X=1, Y=2, Z=4, A=8)',
    56: 'Дистанция извлечения инструмента при парковке, мм',
    57: 'Скорость извлечения инструмента при парковке, мм/мин',
    58: 'Машинная координата позиции парковки, мм',
    59: 'Скорость парковки, мм/мин',
    60: 'Восстанавливать коррекции после M2/M30 (0/1)',
    61: 'Игнорировать защитную дверцу в режиме простоя (0/1)',
    62: 'Разрешить режим сна (0/1)',
    63: 'Действия по сигналу паузы Feed Hold (маска)',
    64: 'Принудительный старт в аварийном режиме Alarm (0/1)',
    65: 'Разрешить коррекцию подачи при поиске Z-щупа (0/1)',

    93: '93',
    94: '94',

    // Разрешение (шаг/мм) — $100–$105
    100: 'Разрешение оси X, шаг/мм',
    101: 'Разрешение оси Y, шаг/мм',
    102: 'Разрешение оси Z, шаг/мм',
    103: 'Разрешение оси A, шаг/мм',

    // Максимальная скорость (G0) — $110–$115
    110: 'Максимальная скорость перемещения по оси X (G0), мм/мин',
    111: 'Максимальная скорость перемещения по оси Y (G0), мм/мин',
    112: 'Максимальная скорость перемещения по оси Z (G0), мм/мин',
    113: 'Максимальная скорость перемещения по оси A (G0), мм/мин',

    // Ускорение — $120–$125
    120: 'Ускорение по оси X, мм/с²',
    121: 'Ускорение по оси Y, мм/с²',
    122: 'Ускорение по оси Z, мм/с²',
    123: 'Ускорение по оси A, мм/с²',

    // Размер рабочего поля — $130–$135
    130: 'Размер рабочего поля по оси X, мм',
    131: 'Размер рабочего поля по оси Y, мм',
    132: 'Размер рабочего поля по оси Z, мм',
    133: 'Размер рабочего поля по оси A, мм',

    // Компенсация люфта — $160–$165
    160: 'Компенсация люфта по оси X, мм',
    161: 'Компенсация люфта по оси Y, мм',
    162: 'Компенсация люфта по оси Z, мм',
    163: 'Компенсация люфта по оси A, мм',

    // Скорость быстрого (грубого) поиска дома — $170–$175
    170: 'Скорость быстрого поиска дома по оси X, мм/мин',
    171: 'Скорость быстрого поиска дома по оси Y, мм/мин',
    172: 'Скорость быстрого поиска дома по оси Z, мм/мин',
    173: 'Скорость быстрого поиска дома по оси A, мм/мин',

    // Скорость точного поиска дома — $180–$185
    180: 'Скорость точного поиска дома по оси X, мм/мин',
    181: 'Скорость точного поиска дома по оси Y, мм/мин',
    182: 'Скорость точного поиска дома по оси Z, мм/мин',
    183: 'Скорость точного поиска дома по оси A, мм/мин',

    // Расстояние отката от датчика при поиске дома — $190–$195
    190: 'Расстояние отката от датчика дома по оси X, мм',
    191: 'Расстояние отката от датчика дома по оси Y, мм',
    192: 'Расстояние отката от датчика дома по оси Z, мм',
    193: 'Расстояние отката от датчика дома по оси A, мм',

    // Расстояние отката спаренной оси при автовыравнивании — $200–$205
    200: 'Откат спаренной оси при автовыравнивании по X, мм',
    201: 'Откат спаренной оси при автовыравнивании по Y, мм',
    202: 'Откат спаренной оси при автовыравнивании по Z, мм',
    203: 'Откат спаренной оси при автовыравнивании по A, мм',

    // Машинная координата в домашнем положении — $210–$215
    210: 'Машинная координата дома по оси X, мм',
    211: 'Машинная координата дома по оси Y, мм',
    212: 'Машинная координата дома по оси Z, мм',
    213: 'Машинная координата дома по оси A, мм',

    // Смена инструмента — $341–$344
    341: 'Режим смены инструмента (0=обычн., 1–3=авто/ручн., 4=игнорировать)',
    342: 'Расстояние зондирования при смене инструмента, мм',
    343: 'Скорость точного замера длины инструмента, мм/мин',
    344: 'Скорость быстрого поиска датчика пробы, мм/мин',

    // Дискретные входы и выходы (Inectra MSC-4US v1.2)
    372: 'Инверсия выходных сигналов (0=NO, 1=NC; маска: SPEN=1, SPD=2, MIST=4, FLD=8)',
    374: 'Переопределение входных сигналов на сервисные I1–I8 (маска)',
    375: 'Переопределение выходов SPEN/SPD/MIST/FLD на сервисные OUT1–OUT4 (M64/M65)',

    // Фирменные настройки Inectra MSC-4US
    450: 'Задержка на разгон шпинделя после M3/M4/S, сек',
    451: 'Включить автовыравнивание портала по двум датчикам (маска: X=1, Y=2, Z=4, A=8)',
    452: 'Основной канал управления (0 = USB, 1 = UART)',
    453: 'Тип устройства на порту UART (0 = Bluetooth HC-06/JDY-31, 1 = Offline-контроллер)',
    454: 'Игнорировать концевой датчик оси вращения во время работы (0/1)'
};


export class ConfigPanel {
    /**
     * @param {import('./CncController.js').CncController} controller
     * @param {Function} onClose Колбэк при закрытии настроек
     */
    constructor(controller, onClose) {
        this.controller = controller;
        this.parent = controller.parent;
        this.onClose = onClose;
        this.ui = {};
        this.draftValues = {}; // Изменённые пользователем значения: { [id]: number }
    }

    async open() {
        const templateUrl = new URL('./configPanel.html', import.meta.url);
        const response = await fetch(templateUrl);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        this.parent.innerHTML = await response.text();
        this.controller?.applyUiTheme?.();
        this.ui = {};
        this.parent.querySelectorAll('[data-ref]').forEach(el => {
            this.ui[el.dataset.ref] = el;
        });

        this.bindUI();
        this.renderFoamDimensionsBlock();
        this.renderAxisSwapBlock();
        this.renderEditorSettingsBlock();

        this.renderAll();

        if (this.controller.isConnected) {
            if (Object.keys(this.controller.machine.raw).length === 0) {
                await this.refreshFromController();
            } else {
                await this.controller.readFoamDimensionsFromG59?.();
                this.renderAll();
            }
        }
    }

    loadSwapRules() {
        try {
            const saved = JSON.parse(localStorage.getItem(AXIS_SWAP_STORAGE_KEY));
            if (Array.isArray(saved) && saved.length > 0) return saved;
        } catch { /* ignore */ }
        return structuredClone(DEFAULT_SWAP_RULES);
    }

    saveSwapRules(rules) {
        localStorage.setItem(AXIS_SWAP_STORAGE_KEY, JSON.stringify(rules));
    }

    renderFoamDimensionsBlock() {
        const leftCol = this.parent.querySelector('.cnc-col-left');
        if (!leftCol || this.parent.querySelector('#cfg-foam-dims-card')) return;

        const dims = this.controller.foamDimensions || { width: 500, length: 1000, height: 500 };
        const card = document.createElement('div');
        card.id = 'cfg-foam-dims-card';
        card.className = 'cnc-card';

        card.innerHTML = `
            <div class="cnc-card-header">
                <span>РАЗМЕРЫ СТАНКА ПЕНОРЕЗА (EEPROM G59)</span>
                <span class="cnc-header-hint">G10 L2 P6</span>
            </div>
            <div class="cfg-kv-list">
                <div class="cfg-kv-row">
                    <span>Ширина (между порталами, X), мм</span>
                    <input type="number" step="1" min="10" id="cfg-foam-w" class="cfg-inline-input" style="width:90px" value="${dims.width}" title="Записывается в G59 X">
                </div>
                <div class="cfg-kv-row">
                    <span>Длина (ход порталов, Y), мм</span>
                    <input type="number" step="1" min="10" id="cfg-foam-l" class="cfg-inline-input" style="width:90px" value="${dims.length}" title="Записывается в G59 Y">
                </div>
                <div class="cfg-kv-row">
                    <span>Высота (стойки порталов, Z), мм</span>
                    <input type="number" step="1" min="10" id="cfg-foam-h" class="cfg-inline-input" style="width:90px" value="${dims.height}" title="Записывается в G59 Z">
                </div>
            </div>
        `;

        leftCol.appendChild(card);

        card.addEventListener('change', async (e) => {
            if (e.target.tagName !== 'INPUT') return;

            const wInput = card.querySelector('#cfg-foam-w');
            const lInput = card.querySelector('#cfg-foam-l');
            const hInput = card.querySelector('#cfg-foam-h');

            const updated = await this.controller.setFoamDimensions({
                width: Number(wInput.value),
                length: Number(lInput.value),
                height: Number(hInput.value)
            });

            if (updated) {
                wInput.value = String(updated.width);
                lInput.value = String(updated.length);
                hInput.value = String(updated.height);
            }

            e.target.classList.add('cfg-inline-saved');
            setTimeout(() => e.target.classList.remove('cfg-inline-saved'), 700);
        });

        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
                e.target.blur();
            }
        });
    }


    renderAxisSwapBlock() {
        const leftCol = this.parent.querySelector('.cnc-col-left');
        if (!leftCol || this.parent.querySelector('#cfg-axis-swap-card')) return;

        const rules = this.loadSwapRules();
        const card = document.createElement('div');
        card.id = 'cfg-axis-swap-card';
        card.className = 'cnc-card';

        const makeOptions = (selected) =>
            AVAILABLE_AXES.map(ax => `<option value="${ax}" ${ax === selected ? 'selected' : ''}>${ax}</option>`).join('');

        card.innerHTML = `
            <div class="cnc-card-header">
                <span>ПАРНАЯ ЗАМЕНА ОСЕЙ (SWAP В G-CODE)</span>
                <span class="cnc-header-hint">X ↔ Y, U ↔ A и др.</span>
            </div>
            <div class="cfg-kv-list" id="cfg-swap-rows">
                ${rules.map((r, idx) => `
                    <div class="cfg-kv-row" data-swap-idx="${idx}" style="gap: 8px;">
                        <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                            <input type="checkbox" class="swap-enabled" ${r.enabled ? 'checked' : ''} style="accent-color:#ff6600;">
                            <span>Пара ${idx + 1}</span>
                        </label>
                        <div style="display:flex; align-items:center; gap:6px; margin-left:auto;">
                            <select class="cnc-inline-select swap-from" style="min-width:54px;">${makeOptions(r.from)}</select>
                            <span style="color:#ff6600; font-weight:bold;">↔</span>
                            <select class="cnc-inline-select swap-to" style="min-width:54px;">${makeOptions(r.to)}</select>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;

        leftCol.appendChild(card);

        // Сохранение при любом изменении чекбокса или селекта
        card.addEventListener('change', () => {
            const updated = [];
            card.querySelectorAll('[data-swap-idx]').forEach(row => {
                updated.push({
                    enabled: row.querySelector('.swap-enabled').checked,
                    from: row.querySelector('.swap-from').value,
                    to: row.querySelector('.swap-to').value
                });
            });
            this.saveSwapRules(updated);
        });
    }


    bindUI() {
        this.ui['btn-cfg-back']?.addEventListener('click', () => this.onClose?.());

        this.ui['btn-connect']?.addEventListener('click', async () => {
            const baudRate = Number(this.ui['baudrate']?.value) || 115200;
            await this.controller.connect(baudRate);
            this.updateConnectionUI();
            if (this.controller.isConnected) {
                if (Object.keys(this.controller.machine.raw).length === 0) {
                    await this.refreshFromController();
                } else {
                    await this.controller.readFoamDimensionsFromG59?.();
                    this.renderAll();
                }
            }

        });

        this.ui['btn-disconnect']?.addEventListener('click', async () => {
            await this.controller.disconnect();
            this.updateConnectionUI();
            this.renderAll();
        });


        this.ui['btn-cfg-refresh']?.addEventListener('click', () => this.refreshFromController());

        this.ui['btn-cfg-save-all']?.addEventListener('click', () => this.saveModified());

        this.ui['cfg-search']?.addEventListener('input', () => this.renderTable());
        this.ui['cfg-category']?.addEventListener('change', () => this.renderTable());

        this.ui['btn-cfg-export']?.addEventListener('click', () => this.exportJson());
        this.ui['btn-cfg-import']?.addEventListener('click', () => this.ui['cfg-file-input']?.click());
        this.ui['cfg-file-input']?.addEventListener('change', (e) => this.importJson(e));

        // Переключение флагов инверсии направления ($3)
        const axisBits = { x: 1, y: 2, z: 4, a: 8 };
        Object.entries(axisBits).forEach(([ax, bit]) => {
            this.ui[`inv-dir-${ax}`]?.addEventListener('change', (e) => {
                const currentMask = this.draftValues[3] !== undefined
                    ? this.draftValues[3]
                    : (this.controller.machine.raw[3] ?? 0);

                const nextMask = e.target.checked
                    ? (currentMask | bit)
                    : (currentMask & ~bit);

                if (nextMask !== (this.controller.machine.raw[3] ?? 0)) {
                    this.draftValues[3] = nextMask;
                } else {
                    delete this.draftValues[3];
                }

                this.updateSaveButton();
                this.renderTable();
            });
        });



    }

    updateConnectionUI() {
        const connected = this.controller.isConnected;
        if (this.ui['btn-connect']) this.ui['btn-connect'].disabled = connected;
        if (this.ui['btn-disconnect']) this.ui['btn-disconnect'].disabled = !connected;
        if (this.ui['baudrate']) this.ui['baudrate'].disabled = connected;
    }

    async refreshFromController() {
        if (!this.controller.isConnected) {
            alert('Сначала подключите COM-порт станка!');
            return;
        }
        const badge = this.ui['cfg-status-badge'];
        if (badge) {
            badge.textContent = 'ЧТЕНИЕ $$...';
            badge.className = 'cnc-badge state-run';
        }
        await this.controller.readMachineConfig(true);
        await this.controller.readFoamDimensionsFromG59?.();

        this.draftValues = {};
        this.renderAll();
    }

    renderAll() {
        const machine = this.controller?.machine;
        if (!machine) return;

        const dims = this.controller.foamDimensions;
        if (dims) {
            const wInp = this.parent.querySelector('#cfg-foam-w');
            const lInp = this.parent.querySelector('#cfg-foam-l');
            const hInp = this.parent.querySelector('#cfg-foam-h');
            if (wInp && document.activeElement !== wInp) wInp.value = String(dims.width);
            if (lInp && document.activeElement !== lInp) lInp.value = String(dims.length);
            if (hInp && document.activeElement !== hInp) hInp.value = String(dims.height);
        }


        const count = Object.keys(machine.raw).length;

        const badge = this.ui['cfg-status-badge'];
        if (badge) {
            badge.textContent = count > 0 ? `ЗАГРУЖЕНО (${count})` : 'НЕТ ДАННЫХ';
            badge.className = `cnc-badge ${count > 0 ? 'state-idle' : 'state-offline'}`;
        }

        // Вспомогательная функция: превращает текстовый элемент в <input type="number"> с мгновенной записью
        const bindNumberCell = (ref, paramId, currentVal, step = 'any', disabled = false) => {
            const el = this.ui[ref];
            if (!el) return;

            el.style.padding = '0';
            el.style.border = 'none';
            el.style.background = 'transparent';

            let input = el.querySelector('input');
            if (!input) {
                el.innerHTML = `<input type="number" step="${step}" class="cfg-inline-input" title="Параметр $${paramId} (нажмите Enter или уберите фокус для записи)">`;
                input = el.querySelector('input');

                input.addEventListener('change', async () => {
                    const val = Number(input.value);
                    if (!Number.isFinite(val)) {
                        input.value = String(this.controller.machine.raw[paramId] ?? currentVal);
                        return;
                    }
                    if (val === Number(this.controller.machine.raw[paramId])) return;

                    await this._instantWriteParam(paramId, val, input);
                });

                input.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') input.blur();
                });
            }

            input.disabled = disabled || count === 0;
            if (document.activeElement !== input) {
                input.value = Number.isFinite(Number(currentVal)) ? String(currentVal) : '0';
            }
        };

        // Вспомогательная функция: превращает текстовый элемент в <select> с мгновенной записью
        const bindSelectCell = (ref, paramId, currentVal, options) => {
            const el = this.ui[ref];
            if (!el) return;

            el.style.padding = '0';
            el.style.border = 'none';
            el.style.background = 'transparent';

            let select = el.querySelector('select');
            if (!select) {
                const optsHtml = options.map(o => `<option value="${o.val}">${o.label}</option>`).join('');
                el.innerHTML = `<select class="cfg-inline-select" title="Параметр $${paramId}">${optsHtml}</select>`;
                select = el.querySelector('select');

                select.addEventListener('change', async () => {
                    const val = Number(select.value);
                    if (val === Number(this.controller.machine.raw[paramId])) return;

                    await this._instantWriteParam(paramId, val, select);
                });
            }

            select.disabled = count === 0;
            select.value = String(Number(currentVal) || 0);
        };

        // 1. Блок: ПАРАМЕТРЫ ОСЕЙ (КИНЕМАТИКА)
        const axesMap = [
            { ax: 'x', idx: 0, disabled: false },
            { ax: 'y', idx: 1, disabled: false },
            { ax: 'z', idx: 2, disabled: false },
            { ax: 'a', idx: 3, disabled: !machine.hasAxisA }
        ];

        if (this.ui['cfg-axes-count']) {
            this.ui['cfg-axes-count'].textContent = machine.hasAxisA ? '4 оси (XYZA)' : '3 оси (XYZ)';
        }

        for (const { ax, idx, disabled } of axesMap) {
            bindNumberCell(`sum-travel-${ax}`, 130 + idx, machine.maxTravel[ax], '0.1', disabled);
            bindNumberCell(`sum-rate-${ax}`,   110 + idx, machine.maxRate[ax],   '1',   disabled);
            bindNumberCell(`sum-accel-${ax}`,  120 + idx, machine.acceleration[ax], '1', disabled);
            bindNumberCell(`sum-steps-${ax}`,  100 + idx, machine.stepsPerMm[ax], '0.001', disabled);
        }

        // Синхронизация чекбоксов инверсии направления ($3)
        const effectiveMask = this.draftValues[3] !== undefined
            ? this.draftValues[3]
            : (machine.raw[3] ?? 0);

        if (this.ui['inv-dir-x']) this.ui['inv-dir-x'].checked = Boolean(effectiveMask & 1);
        if (this.ui['inv-dir-y']) this.ui['inv-dir-y'].checked = Boolean(effectiveMask & 2);
        if (this.ui['inv-dir-z']) this.ui['inv-dir-z'].checked = Boolean(effectiveMask & 4);
        if (this.ui['inv-dir-a']) {
            this.ui['inv-dir-a'].checked = Boolean(effectiveMask & 8);
            this.ui['inv-dir-a'].disabled = !machine.hasAxisA;
        }

        // 2. Блок: ШПИНДЕЛЬ / ЛАЗЕР / СТРУНА ($30, $31, $32)
        bindNumberCell('sum-max-rpm', 30, machine.spindle.maxRpm, '1');
        bindNumberCell('sum-min-rpm', 31, machine.spindle.minRpm, '1');
        bindSelectCell('sum-laser-mode', 32, machine.raw[32] ?? (machine.spindle.laserMode ? 1 : 0), [
            { val: 0, label: 'Фрезер (0)' },
            { val: 1, label: 'Лазер (1)' },
            { val: 2, label: 'Токарный (2)' },
            { val: 3, label: 'Нож (3)' }
        ]);

        // 3. Блок: ЛИМИТЫ И ПОИСК ДОМА ($20, $21, $22, $13)
        const onOffOpts = [
            { val: 0, label: 'Выкл (0)' },
            { val: 1, label: 'Вкл (1)' }
        ];
        bindSelectCell('sum-soft-limits', 20, machine.raw[20] ?? 0, onOffOpts);
        bindSelectCell('sum-hard-limits', 21, machine.raw[21] ?? 0, onOffOpts);
        bindSelectCell('sum-homing',      22, machine.raw[22] ?? 0, onOffOpts);
        bindSelectCell('sum-units',       13, machine.raw[13] ?? 0, [
            { val: 0, label: 'Миллиметры (0)' },
            { val: 1, label: 'Дюймы (1)' }
        ]);

        this.updateConnectionUI();
        this.updateSaveButton();
        this.renderTable();
    }

    /**
     * Мгновенно записывает изменённый параметр из левой панели в EEPROM контроллера
     */
    async _instantWriteParam(id, value, controlEl) {
        if (!this.controller.isConnected) {
            alert('Нет подключения к станку!');
            this.renderAll();
            return;
        }

        await this.controller.sendLine(`$${id}=${value}`);
        this.controller.machine.updateFromRaw({ [id]: value });
        this._syncControllerState?.();
        delete this.draftValues[id];

        // Визуальная подсветка успешной записи
        if (controlEl) {
            controlEl.classList.add('cfg-inline-saved');
            setTimeout(() => controlEl.classList.remove('cfg-inline-saved'), 700);
        }

        this.renderAll();
    }

    renderTable() {
        const tbody = this.ui['cfg-table-body'];
        if (!tbody) return;

        const raw = this.controller?.machine?.raw || {};
        const ids = Object.keys(raw)
            .map(Number)
            .filter(id => Number.isFinite(id) && Number.isFinite(Number(raw[id])))
            .sort((a, b) => a - b);

        if (ids.length === 0) return;

        const query = (this.ui['cfg-search']?.value || '').trim().toLowerCase();
        const category = this.ui['cfg-category']?.value || 'all';

        const filtered = ids.filter(id => {
            const desc = (GRBL_PARAM_DESCRIPTIONS[id] || `Параметр $${id}`).toLowerCase();
            const isMod = Number.isFinite(this.draftValues[id]) && this.draftValues[id] !== Number(raw[id]);

            if (category === 'modified' && !isMod) return false;

            // Оси: шаги ($100-$105), скорости ($110-$115), ускорения ($120-$125), компенсация люфта ($160-$165)
            if (category === 'axes') {
                const isAxisMotion = (id >= 100 && id <= 125) || (id >= 160 && id <= 165);
                if (!isAxisMotion) return false;
            }

            // Рабочее поле, лимиты и поиск дома ($20-$27, $40-$46, $130-$135, $170-$215, $451)
            if (category === 'travel') {
                const isLimitsOrHoming =
                    (id >= 20 && id <= 27) ||
                    (id >= 40 && id <= 46) ||
                    (id >= 130 && id <= 135) ||
                    (id >= 170 && id <= 215) ||
                    id === 451;
                if (!isLimitsOrHoming) return false;
            }

            // Шпиндель / Лазер / Накал ($30-$36, $450)
            if (category === 'spindle') {
                const isSpindle = (id >= 30 && id <= 36) || id === 450;
                if (!isSpindle) return false;
            }

            // Системные и сигналы ($0-$19, $37-$39, $56-$65, смена инструмента и порты $341-$376, прочие $452+)
            if (category === 'system') {
                const isSystem =
                    id <= 19 ||
                    (id >= 37 && id <= 39) ||
                    (id >= 56 && id <= 65) ||
                    (id >= 341 && id <= 376) ||
                    id >= 452;
                if (!isSystem) return false;
            }

            if (query) {
                return `$${id}`.includes(query) || String(id).includes(query) || desc.includes(query);
            }
            return true;
        });

        if (this.ui['cfg-total-count']) {
            this.ui['cfg-total-count'].textContent = `Показано: ${filtered.length} из ${ids.length}`;
        }

        tbody.innerHTML = '';
        for (const id of filtered) {
            const currentVal = Number(raw[id]);
            const rawDraft = this.draftValues[id];
            const editedVal = Number.isFinite(rawDraft) ? rawDraft : currentVal;
            const isModified = editedVal !== currentVal;

            const row = document.createElement('div');
            row.className = `cfg-param-row ${isModified ? 'is-modified' : ''}`;

            row.innerHTML = `
            <div class="cfg-param-id">$${id}</div>
            <div class="cfg-param-desc" title="${GRBL_PARAM_DESCRIPTIONS[id] || ''}">${GRBL_PARAM_DESCRIPTIONS[id] || 'Системный параметр grblHAL'}</div>
            <div class="cfg-param-current">${currentVal}</div>
            <div>
                <input type="number" step="any" class="cfg-param-input" value="${editedVal}">
            </div>
            <div style="text-align:center">
                <button class="cnc-btn-mini ${isModified ? 'cnc-btn-orange' : ''}" ${!isModified ? 'disabled' : ''}>Записать</button>
            </div>
        `;

            const input = row.querySelector('input');
            const btn = row.querySelector('button');

            input.addEventListener('input', () => {
                const rawStr = input.value.trim();
                const num = Number(rawStr);

                if (rawStr !== '' && Number.isFinite(num) && num !== currentVal) {
                    this.draftValues[id] = num;
                    row.classList.add('is-modified');
                    btn.disabled = false;
                    btn.classList.add('cnc-btn-orange');
                } else {
                    delete this.draftValues[id];
                    row.classList.remove('is-modified');
                    btn.disabled = true;
                    btn.classList.remove('cnc-btn-orange');
                }

                // Если вручную изменили маску инверсии направления ($3) — сразу обновляем чекбоксы слева
                if (id === 3) {
                    const mask = (rawStr !== '' && Number.isFinite(num)) ? num : currentVal;
                    if (this.ui['inv-dir-x']) this.ui['inv-dir-x'].checked = Boolean(mask & 1);
                    if (this.ui['inv-dir-y']) this.ui['inv-dir-y'].checked = Boolean(mask & 2);
                    if (this.ui['inv-dir-z']) this.ui['inv-dir-z'].checked = Boolean(mask & 4);
                    if (this.ui['inv-dir-a']) this.ui['inv-dir-a'].checked = Boolean(mask & 8);
                }

                this.updateSaveButton();
            });

            btn.addEventListener('click', async () => {
                const valToWrite = Number(input.value);
                if (!Number.isFinite(valToWrite)) return;
                await this.writeSingleParam(id, valToWrite);
            });

            tbody.appendChild(row);
        }
    }



    updateSaveButton() {
        const btn = this.ui['btn-cfg-save-all'];
        if (!btn) return;
        const modCount = Object.keys(this.draftValues).length;
        btn.disabled = modCount === 0;
        btn.textContent = `Сохранить изменения (${modCount})`;
    }

    async writeSingleParam(id, value) {
        if (!this.controller.isConnected) {
            alert('Нет подключения к станку!');
            return;
        }
        await this.controller.sendLine(`$${id}=${value}`);
        this.controller.machine.updateFromRaw({ [id]: value });
        this._syncControllerState();
        delete this.draftValues[id];
        this.renderAll();
    }

    async saveModified() {
        if (!this.controller.isConnected) {
            alert('Нет подключения к станку!');
            return;
        }
        const entries = Object.entries(this.draftValues);
        for (const [id, val] of entries) {
            await this.controller.sendLine(`$${id}=${val}`);
            this.controller.machine.updateFromRaw({ [Number(id)]: val });
            await new Promise(r => setTimeout(r, 40)); // Пауза для записи в EEPROM
        }
        this._syncControllerState();
        this.draftValues = {};
        this.renderAll();
    }

    /**
    * Синхронизирует зависимые настройки контроллера после записи параметров EEPROM
    */

    _syncControllerState() {
        if (this.controller.machine.spindle.maxRpm > 0) {
            this.controller.maxPowerS = this.controller.machine.spindle.maxRpm;
        }
        this.controller.updateEnableJogUI?.();
        this.controller.updateLaserModeUI?.();
        this.controller.updateHomingUI?.();
    }

    exportJson() {
        const data = JSON.stringify(this.controller.machine.raw, null, 2);
        const blob = new Blob([data], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `grbl_config_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
    }
    importJson(e) {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const parsed = JSON.parse(reader.result);
                for (const [k, v] of Object.entries(parsed)) {
                    const id = Number(k);
                    const val = Number(v);
                    if (!Number.isNaN(id) && !Number.isNaN(val) && this.controller.machine.raw[id] !== val) {
                        this.draftValues[id] = val;
                    }
                }
                this.renderAll();
            } catch {
                alert('Ошибка чтения файла конфигурации JSON.');
            }
        };
        reader.readAsText(file);
        e.target.value = '';
    }

    //const sizes =[9,11,12,13,14,16,18,20];


    renderEditorSettingsBlock() {

        const savedTheme = localStorage.getItem(UI_THEME_STORAGE_KEY) || 'default';

        const leftCol = this.parent.querySelector('.cnc-col-left');
        if (!leftCol || this.parent.querySelector('#cfg-editor-settings-card')) return;

        const savedSize = Number(localStorage.getItem(EDITOR_FONT_SIZE_KEY)) || 13;
        const sizes = [9,11,12,13,14,16,18,20];
        const isFeedCompEnabled = localStorage.getItem(INECTRA_FEED_COMP_KEY) === 'true';
        const isRememberViewMode = localStorage.getItem(REMEMBER_VIEW_MODE_KEY) !== 'false';

        const card = document.createElement('div');
        card.id = 'cfg-editor-settings-card';
        card.className = 'cnc-card';

        const optionsHtml = sizes
            .map(sz => `<option value="${sz}" ${sz === savedSize ? 'selected' : ''}>${sz} px</option>`)
            .join('');

        card.innerHTML = `
            <div class="cnc-card-header">
                <span>ИНТЕРФЕЙС И РЕДАКТОР G-CODE</span>
                <span class="cnc-header-hint">Ace Editor</span>
            </div>
            <div class="cfg-kv-list">
                <div class="cfg-kv-row">
                    <span>Размер шрифта G-кода</span>
                    <select id="cfg-editor-font-size" class="cfg-inline-select" style="min-width: 90px;">
                        ${optionsHtml}
                    </select>
                </div>
                <div class="cfg-kv-row" title="Пересчитывает подачу F в G1 для 4-осевой пенорезки на Inectra (компенсация 4D-вектора XY+ZA)">
                    <span>Компенсация подачи F (4 оси Inectra)</span>
                    <input type="checkbox" id="cfg-inectra-feed-comp" ${isFeedCompEnabled ? 'checked' : ''} style="accent-color:#ff6600; cursor:pointer;">
                </div>
                <div class="cfg-kv-row" title="Сохранять выбранный режим станка (Лазер/Фрезер/Пенорез L/R) и вид/проекцию 3D-сцены между перезагрузками страницы">
                    <span>Запоминать режим станка и вид 3D</span>
                    <input type="checkbox" id="cfg-remember-view-mode" ${isRememberViewMode ? 'checked' : ''} style="accent-color:#ff6600; cursor:pointer;">
                </div>
                
                <div class="cfg-kv-row">
                    <span>Цветовая тема интерфейса</span>
                    <select id="cfg-ui-theme" class="cfg-inline-select" style="min-width: 130px;">
                    <option value="default" ${savedTheme === 'default' ? 'selected' : ''}>Цветная</option>
                    <option value="orange"  ${savedTheme === 'orange' ? 'selected' : ''}>Оранжевая</option>
                    <option value="blue"    ${savedTheme === 'blue' ? 'selected' : ''}>Голубая</option>
                    </select>
                </div>
                
            </div>
        `;

        leftCol.appendChild(card);

        const selectEl = card.querySelector('#cfg-editor-font-size');
        selectEl.addEventListener('change', () => {
            const newSize = Number(selectEl.value) || 13;
            localStorage.setItem(EDITOR_FONT_SIZE_KEY, String(newSize));
            if (this.controller) {
                this.controller.editorFontSize = newSize;
            }
            selectEl.classList.add('cfg-inline-saved');
            setTimeout(() => selectEl.classList.remove('cfg-inline-saved'), 700);
        });

        const feedCompEl = card.querySelector('#cfg-inectra-feed-comp');
        feedCompEl.addEventListener('change', () => {
            localStorage.setItem(INECTRA_FEED_COMP_KEY, String(feedCompEl.checked));
            this.controller?.updateFeedCompButtonUI?.();
        });

        const rememberEl = card.querySelector('#cfg-remember-view-mode');
        rememberEl.addEventListener('change', () => {
            const enabled = rememberEl.checked;
            localStorage.setItem(REMEMBER_VIEW_MODE_KEY, String(enabled));
            if (enabled) {
                this.controller?.saveWorkspacePreferences?.();
            } else {
                this.controller?.clearWorkspacePreferences?.();
            }
        });

        const themeEl = card.querySelector('#cfg-ui-theme');
        themeEl.addEventListener('change', () => {
            const newTheme = themeEl.value;
            localStorage.setItem(UI_THEME_STORAGE_KEY, newTheme);
            this.controller?.applyUiTheme?.(newTheme);

            themeEl.classList.add('cfg-inline-saved');
            setTimeout(() => themeEl.classList.remove('cfg-inline-saved'), 700);
        });

    }


}
