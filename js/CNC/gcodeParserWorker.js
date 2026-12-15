// js/CNC/gcodeParserWorker.js
self.onmessage = ({ data }) => {
    const {
        jobId,
        rawGcode = '',
        mode = 'laser',
        axisCount = 3,
        fourthLetter = 'A',
        foamSpanX = 500,
        mirrorFoamX = false
    } = data;

    const xyX = mirrorFoamX ? foamSpanX : 0;
    const zaX = mirrorFoamX ? 0 : foamSpanX;
    const fourth = fourthLetter.toUpperCase();

    const pos = [], rows = [], types = [], rowEndPositions = [];

    const pushSeg = (x1, y1, z1, x2, y2, z2, r, t) => {
        pos.push(x1, y1, z1, x2, y2, z2);
        rows.push(r, r);
        types.push(t, t);
    };

    const bounds = {
        X: { min: Infinity, max: -Infinity, hasMove: false },
        Y: { min: Infinity, max: -Infinity, hasMove: false },
        Z: { min: Infinity, max: -Infinity, hasMove: false },
        [fourth]: { min: Infinity, max: -Infinity, hasMove: false }
    };

    const trackPoint = (pt) => {
        const axes = (axisCount >= 4 && mode !== 'printer') ? ['X', 'Y', 'Z', fourth] : ['X', 'Y', 'Z'];
        for (const ax of axes) {
            const key = ax === fourth ? 'a' : ax.toLowerCase();
            const val = pt[key];
            if (!Number.isFinite(val)) continue;
            if (!bounds[ax].hasMove) {
                bounds[ax].min = val;
                bounds[ax].max = val;
                bounds[ax].hasMove = true;
            } else {
                if (val < bounds[ax].min) bounds[ax].min = val;
                if (val > bounds[ax].max) bounds[ax].max = val;
            }
        }
    };

    let cur = { x: 0, y: 0, z: 0, a: 0, e: 0 };
    let motion = 0;
    let rel = false;
    let relE = false; // M82 = абсолютный E (по умолчанию), M83 = относительный E
    let scale = 1;
    let plane = 'G17';

    const lines = rawGcode.split(/\r?\n/);

    for (let r = 0; r < lines.length; r++) {
        const clean = lines[r].replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim().toUpperCase();
        if (!clean || clean.startsWith('$')) continue;
        const tokens = clean.match(/[A-Z][+-]?\d*\.?\d+/g);
        if (!tokens) continue;

        let nxt = { ...cur };
        let i = 0, j = 0, k = 0, rad = null;
        let moved = false;
        let isSetPos = false; // G92

        for (const tok of tokens) {
            const c = tok[0], v = parseFloat(tok.slice(1));
            if (Number.isNaN(v)) continue;

            if (c === 'G') {
                const g = Math.round(v * 10) / 10;
                if (g <= 3 && Number.isInteger(g)) motion = g;
                else if (g === 17 || g === 18 || g === 19) plane = `G${g}`;
                else if (g === 20) scale = 25.4;
                else if (g === 21) scale = 1;
                else if (g === 90) { rel = false; relE = false; }
                else if (g === 91) { rel = true; relE = true; }
                else if (g === 92) isSetPos = true;
            } else if (c === 'M') {
                const m = Math.trunc(v);
                if (m === 82) relE = false;
                else if (m === 83) relE = true;
            } else if (c === 'X') {
                if (isSetPos) cur.x = nxt.x = v * scale;
                else { nxt.x = rel ? cur.x + v * scale : v * scale; moved = true; }
            } else if (c === 'Y') {
                if (isSetPos) cur.y = nxt.y = v * scale;
                else { nxt.y = rel ? cur.y + v * scale : v * scale; moved = true; }
            } else if (c === 'Z') {
                if (isSetPos) cur.z = nxt.z = v * scale;
                else { nxt.z = rel ? cur.z + v * scale : v * scale; moved = true; }
            } else if (c === 'E') {
                if (isSetPos) cur.e = nxt.e = v * scale;
                else { nxt.e = relE ? cur.e + v * scale : v * scale; moved = true; }
            } else if (c === fourth || c === 'A') {
                if (isSetPos) cur.a = nxt.a = v * scale;
                else { nxt.a = rel ? cur.a + v * scale : v * scale; moved = true; }
            } else if (c === 'I') i = v * scale;
            else if (c === 'J') j = v * scale;
            else if (c === 'K') k = v * scale;
            else if (c === 'R') rad = v * scale;
        }

        if (isSetPos || !moved) continue;

        const hasSpatialMove =
            Math.abs(nxt.x - cur.x) > 1e-6 ||
            Math.abs(nxt.y - cur.y) > 1e-6 ||
            Math.abs(nxt.z - cur.z) > 1e-6 ||
            Math.abs(nxt.a - cur.a) > 1e-6;

        if (!hasSpatialMove) {
            // Чистый ретракт или выдавливание на месте (G1 E-2)
            rowEndPositions.push({ rowIndex: r, wpos: { ...nxt } });
            cur = nxt;
            continue;
        }

        trackPoint(cur);
        trackPoint(nxt);

        const rapid = motion === 0;
        const deltaE = nxt.e - cur.e;

        if (mode === 'printer') {
            // Тип 4 = экструзия пластика (G1/G2/G3 с положительным dE), Тип 0 = холостой переход / ретракт
            const isExtruding = !rapid && deltaE > 1e-6;
            const segType = isExtruding ? 4 : 0;

            if (motion === 2 || motion === 3) {
                appendArc(pushSeg, cur, nxt, motion === 2, plane, i, j, k, rad, r, segType);
            } else {
                pushSeg(cur.x, cur.y, cur.z, nxt.x, nxt.y, nxt.z, r, segType);
            }
        } else if (mode === 'foam') {
            const p1s = { y: cur.x, z: cur.y }, p1e = { y: nxt.x, z: nxt.y };
            const p2s = axisCount >= 4 ? { y: cur.a, z: cur.z } : p1s;
            const p2e = axisCount >= 4 ? { y: nxt.a, z: nxt.z } : p1e;

            pushSeg(xyX, p1s.y, p1s.z, xyX, p1e.y, p1e.z, r, rapid ? 0 : 1);
            pushSeg(zaX, p2s.y, p2s.z, zaX, p2e.y, p2e.z, r, rapid ? 0 : 2);

            if (!rapid) {
                const len = Math.max(Math.hypot(p1e.y - p1s.y, p1e.z - p1s.z), Math.hypot(p2e.y - p2s.y, p2e.z - p2s.z));
                const steps = Math.max(1, Math.ceil(len / 8));
                for (let s = 0; s <= steps; s++) {
                    const t = s / steps;
                    pushSeg(
                        xyX, p1s.y + (p1e.y - p1s.y) * t, p1s.z + (p1e.z - p1s.z) * t,
                        zaX, p2s.y + (p2e.y - p2s.y) * t, p2s.z + (p2e.z - p2s.z) * t, r, 3
                    );
                }
            }
        } else if (motion === 2 || motion === 3) {
            appendArc(pushSeg, cur, nxt, motion === 2, plane, i, j, k, rad, r, 1);
        } else {
            pushSeg(cur.x, cur.y, cur.z, nxt.x, nxt.y, nxt.z, r, rapid ? 0 : 1);
        }

        rowEndPositions.push({ rowIndex: r, wpos: { ...nxt } });
        cur = nxt;
    }

    const positions = new Float32Array(pos);
    const rowIndices = new Float32Array(rows);
    const lineTypes = new Float32Array(types);

    const axisBounds = {};
    const activeAxes = (axisCount >= 4 && mode !== 'printer') ? ['X', 'Y', 'Z', fourth] : ['X', 'Y', 'Z'];
    for (const ax of activeAxes) {
        const b = bounds[ax];
        if (b && b.hasMove) {
            axisBounds[ax] = {
                min: Number(b.min.toFixed(2)),
                max: Number(b.max.toFixed(2)),
                size: Number((b.max - b.min).toFixed(2))
            };
        } else {
            axisBounds[ax] = { min: 0, max: 0, size: 0 };
        }
    }

    self.postMessage(
        { jobId, positions, rowIndices, lineTypes, rowEndPositions, axisBounds },
        [positions.buffer, rowIndices.buffer, lineTypes.buffer]
    );
};

function appendArc(pushSeg, s, e, cw, plane, i, j, k, rVal, row, segType = 1) {
    const dx = e.x - s.x, dy = e.y - s.y, dz = e.z - s.z;
    let [p1, p2, c1, c2] = plane === 'G18' ? [dz, dx, k, i] : plane === 'G19' ? [dy, dz, j, k] : [dx, dy, i, j];

    if (rVal !== null) {
        const d = Math.hypot(p1, p2), r = Math.abs(rVal);
        if (d > 1e-6 && r >= d / 2) {
            const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
            const sign = (cw ? -1 : 1) * (rVal < 0 ? -1 : 1);
            c1 = p1 / 2 - sign * h * (p2 / d);
            c2 = p2 / 2 + sign * h * (p1 / d);
        }
    }

    const radius = Math.hypot(c1, c2);
    if (radius < 1e-5) return pushSeg(s.x, s.y, s.z, e.x, e.y, e.z, row, segType);

    const a0 = Math.atan2(-c2, -c1), a1 = Math.atan2(p2 - c2, p1 - c1);
    const TAU = 2 * Math.PI;

    let sweep = (cw ? a0 - a1 : a1 - a0) % TAU;
    if (sweep < 0) sweep += TAU;
    if (sweep <= 1e-6 || TAU - sweep <= 1e-6) {
        sweep = TAU;
    }

    const steps = Math.max(8, Math.ceil((radius * sweep) / 1.5));
    let prev = { ...s };
    for (let st = 1; st <= steps; st++) {
        const t = st / steps, ang = cw ? a0 - sweep * t : a0 + sweep * t;
        const u = c1 + radius * Math.cos(ang), v = c2 + radius * Math.sin(ang);
        const cur = plane === 'G17' ? { x: s.x + u, y: s.y + v, z: s.z + dz * t }
            : plane === 'G18' ? { z: s.z + u, x: s.x + v, y: s.y + dy * t }
                : { y: s.y + u, z: s.z + v, x: s.x + dx * t };
        pushSeg(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z, row, segType);
        prev = cur;
    }
}


