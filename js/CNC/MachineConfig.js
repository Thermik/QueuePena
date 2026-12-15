// js/CNC/MachineConfig.js

export class MachineConfig {
    constructor(rawParams = {}) {
        /** Сырой словарь всех параметров: { 0: 10.0, 30: 24000, ... } */
        this.raw = {};

        /** Лимиты осей (мм): $130, $131, $132, $133 */
        this.maxTravel = { x: 0, y: 0, z: 0, a: 0 };

        /** Максимальные скорости (мм/мин): $110, $111, $112, $113 */
        this.maxRate = { x: 0, y: 0, z: 0, a: 0 };

        /** Ускорения (мм/с²): $120, $121, $122, $123 */
        this.acceleration = { x: 0, y: 0, z: 0, a: 0 };

        /** Шагов на мм: $100, $101, $102, $103 */
        this.stepsPerMm = { x: 0, y: 0, z: 0, a: 0 };

        /** Инверсия направления движения осей (битовая маска $3): X=1, Y=2, Z=4, A=8 */
        this.dirInvert = { x: false, y: false, z: false, a: false };


        /** Параметры шпинделя / лазера / накала */
        this.spindle = {
            maxRpm: 1000,    // $30
            minRpm: 0,       // $31
            laserMode: false // $32 === 1
        };

        /** Системные флаги */
        this.system = {
            softLimits: false, // $20 === 1
            hardLimits: false, // $21 === 1
            homing: false,     // $22 === 1
            reportInches: false // $13 === 1
        };

        /** Определён ли 4-осевой станок (есть ли параметры $103/$113/$133) */
        this.hasAxisA = false;

        this.updateFromRaw(rawParams);
    }

    /**
     * Обновляет конфигурацию из словаря { [id]: number }
     */
    updateFromRaw(rawParams) {
        this.raw = { ...this.raw, ...rawParams };
        const get = (id, def = 0) => (this.raw[id] !== undefined ? Number(this.raw[id]) : def);

        this.stepsPerMm = {
            x: get(100),
            y: get(101),
            z: get(102),
            a: get(103)
        };

        const dirMask = get(3, 0);
        this.dirInvert = {
            x: Boolean(dirMask & 1), // бит 0 (1)
            y: Boolean(dirMask & 2), // бит 1 (2)
            z: Boolean(dirMask & 4), // бит 2 (4)
            a: Boolean(dirMask & 8)  // бит 3 (8)
        };

        this.maxRate = {
            x: get(110),
            y: get(111),
            z: get(112),
            a: get(113)
        };

        this.acceleration = {
            x: get(120),
            y: get(121),
            z: get(122),
            a: get(123)
        };

        this.maxTravel = {
            x: get(130),
            y: get(131),
            z: get(132),
            a: get(133)
        };

        this.spindle = {
            maxRpm: get(30, 1000),
            minRpm: get(31, 0),
            laserMode: get(32, 0) === 1
        };

        this.system = {
            reportInches: get(13, 0) === 1,
            softLimits: get(20, 0) === 1,
            hardLimits: get(21, 0) === 1,
            homing: get(22, 0) === 1
        };

        // В grblHAL при наличии 4-й оси присутствуют настройки $103 / $113 / $133
        this.hasAxisA = this.raw[103] !== undefined || this.raw[113] !== undefined;
    }

    /** Получить произвольный параметр по номеру (например, config.get(30)) */
    get(id) {
        return this.raw[id];
    }
}
