// js/CNC/GcodeViewer3D.js
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/*
const VERTEX_SHADER = /!* glsl *!/ `
    attribute float aRowIndex;
    attribute float aType;
    uniform float uCurrentRow;
    uniform float uFutureOpacity;
    varying vec4 vColor;
    void main() {
        bool done = (uCurrentRow >= 0.0) && (aRowIndex <= uCurrentRow);
        int t = int(aType + 0.5);

        // Цвета невыполненной (будущей) траектории
        vec4 col = vec4(0.38, 0.40, 0.50, 0.35);
        if (t == 1) col = vec4(1.00, 0.40, 0.00, 0.55);
        else if (t == 2) col = vec4(0.14, 0.78, 0.93, 0.55);
        else if (t == 3) col = vec4(1.00, 0.67, 0.27, 0.18);
        else if (t == 4) col = vec4(0.14, 0.78, 0.93, 0.85); // 3D-печать: будущий пластик

        if (done) {
            if (t == 0) col = vec4(0.67, 0.71, 0.78, 0.50);
            else if (t == 3) col = vec4(0.01, 0.96, 0.79, 0.35);
            else if (t == 4) col = vec4(1.00, 0.42, 0.00, 1.00); // 3D-печать: уже уложенный пластик
            else col = vec4(0.01, 0.96, 0.79, 1.00);
        } else {
            // Регулировка прозрачности той части траектории, до которой ещё не дошло сопло
            col.a *= clamp(uFutureOpacity, 0.0, 1.0);
        }

        vColor = col;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
`;
*/

const VERTEX_SHADER = /* glsl */ `
    attribute float aRowIndex;
    attribute float aType;
    uniform float uCurrentRow;
    uniform float uCurrentZ;
    uniform float uFutureOpacity;
    varying vec4 vColor;
    void main() {
        bool done = (uCurrentRow >= 0.0) && (aRowIndex <= uCurrentRow);
        int t = int(aType + 0.5);

        // Цвета невыполненной (будущей) траектории
        vec4 col = vec4(0.38, 0.40, 0.50, 0.35);
        if (t == 1) col = vec4(1.00, 0.40, 0.00, 0.55);
        else if (t == 2) col = vec4(0.14, 0.78, 0.93, 0.55);
        else if (t == 3) col = vec4(1.00, 0.67, 0.27, 0.18);
        else if (t == 4) col = vec4(0.14, 0.78, 0.93, 0.85); // 3D-печать: будущий пластик (голубой)

        if (done) {
            if (t == 0) {
                col = vec4(0.67, 0.71, 0.78, 0.50);
            } else if (t == 3) {
                col = vec4(0.01, 0.96, 0.79, 0.35);
            } else if (t == 4) {
                // Проверяем, принадлежит ли линия текущему слою (по координате Z сопла)
                bool isCurrentLayer = (uCurrentZ > -9000.0) && (abs(position.z - uCurrentZ) < 0.02);
                if (isCurrentLayer) {
                    col = vec4(0.01, 0.96, 0.79, 1.00); // Текущий слой — ярко-бирюзовый (3-й цвет)
                } else {
                    col = vec4(1.00, 0.42, 0.00, 1.00); // Предыдущие слои — оранжевые
                }
            } else {
                col = vec4(0.01, 0.96, 0.79, 1.00);
            }
        } else {
            // Регулировка прозрачности той части траектории, до которой ещё не дошло сопло
            col.a *= clamp(uFutureOpacity, 0.0, 1.0);
        }

        vColor = col;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
`;



const FRAGMENT_SHADER = /* glsl */ `
    varying vec4 vColor;
    void main() {
        if (vColor.a <= 0.001) discard;
        gl_FragColor = vColor;
    }
`;

export class GcodeViewer3D {
    constructor(container) {
        this.container = container;
        if (!this.container) return;

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x1a1e24);

        const w = container.clientWidth || 400;
        const h = container.clientHeight || 300;
        this.perspCamera = new THREE.PerspectiveCamera(45, w / h, 0.1, 20000);
        this.perspCamera.up.set(0, 0, 1);
        this.perspCamera.position.set(680, -340, 320);

        this.orthoHalfHeight = 180;
        this.orthoCamera = new THREE.OrthographicCamera(-180, 180, 180, -180, -10000, 20000);
        this.orthoCamera.up.set(0, 0, 1);
        this._updateOrthoFrustum();

        this.projectionMode = 'perspective';
        this.viewPreset = '3d';
        this.camera = this.perspCamera;

        this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.setSize(w, h);
        container.appendChild(this.renderer.domElement);

        this.pathGroup = new THREE.Group();
        this.scene.add(this.pathGroup);

        this.pathUniforms = {
            uCurrentRow: { value: -1.0 },
            uCurrentZ: { value: -9999.0 },
            uFutureOpacity: { value: 1.0 }
        };

        this.pathMaterial = new THREE.ShaderMaterial({
            uniforms: this.pathUniforms,
            vertexShader: VERTEX_SHADER,
            fragmentShader: FRAGMENT_SHADER,
            transparent: true,
            depthWrite: false
        });

        this._rowEndPositions = [];
        this._lastOptions = { mode: 'laser', axisCount: 4, fourthLetter: 'A', foamSpanX: 500, mirrorFoamX: false };
        this._gridStep = 10;
        this._parseJobId = 0;

        this._worker = new Worker(new URL('./gcodeParserWorker.js', import.meta.url), { type: 'module' });

        this._worker.onmessage = ({ data }) => {
            if (data.jobId !== this._parseJobId) return;
            this.axisBounds = data.axisBounds || null;
            this._applyBuffers(data);
            this._pendingMeta?.onDone?.(data.axisBounds);
        };

        this._initControls();
        this._initHelpers();
        this._initToolMarker();
        this._initResizeObserver();
        this.requestRender();
    }

    /**
     * Задаёт прозрачность (0.0 – 1.0) для невыполненной части траектории (до которой ещё не дошло сопло).
     */
    setFutureOpacity(opacity) {
        const clamped = Math.max(0, Math.min(1, Number(opacity)));
        if (!Number.isFinite(clamped)) return;
        this.pathUniforms.uFutureOpacity.value = clamped;
        this.requestRender();
    }

    requestRender() {
        if (this._renderScheduled || !this.renderer) return;
        this._renderScheduled = true;
        this._rafId = requestAnimationFrame(() => {
            this._renderScheduled = false;
            const damping = this.controls?.update();
            this.renderer?.render(this.scene, this.camera);
            if (damping) this.requestRender();
        });
    }

    _initControls() {
        const target = this.controls ? this.controls.target.clone() : new THREE.Vector3();
        this.controls?.dispose();
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.target.copy(target);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.08;

        const is2D = this.viewPreset !== '3d';
        this.controls.enableRotate = !is2D;
        this.controls.mouseButtons = is2D
            ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
            : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };

        this.controls.addEventListener('change', () => this.requestRender());
        this.controls.update();
        this.requestRender();
    }

    setProjection(mode) {
        if (this.projectionMode === mode) return;
        const target = this.controls.target.clone();
        const pos = this.camera.position.clone();
        const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov * 0.5);
        this.projectionMode = mode;

        if (mode === 'orthographic') {
            this.orthoHalfHeight = Math.max(10, pos.distanceTo(target)) * Math.tan(fovRad);
            this._updateOrthoFrustum();
            this.orthoCamera.position.copy(pos);
            this.orthoCamera.up.copy(this.camera.up);
            this.camera = this.orthoCamera;
        } else {
            const dist = this.orthoHalfHeight / Math.tan(fovRad);
            const dir = pos.sub(target).normalize();
            if (dir.lengthSq() < 1e-6) dir.set(0.6, -0.8, 0.7).normalize();
            this.perspCamera.position.copy(target).addScaledVector(dir, dist);
            this.perspCamera.up.copy(this.camera.up);
            this.camera = this.perspCamera;
        }
        this._initControls();
    }

    _updateOrthoFrustum() {
        const aspect = (this.container?.clientWidth || 400) / Math.max(1, this.container?.clientHeight || 300);
        this.orthoCamera.left = -this.orthoHalfHeight * aspect;
        this.orthoCamera.right = this.orthoHalfHeight * aspect;
        this.orthoCamera.top = this.orthoHalfHeight;
        this.orthoCamera.bottom = -this.orthoHalfHeight;
        this.orthoCamera.updateProjectionMatrix();
    }

    setViewPreset(preset) {
        this.viewPreset = preset;
        this.setProjection(preset === '3d' ? 'perspective' : 'orthographic');
        this.fitToPath();
        this._initControls();
    }

    _initHelpers() {
        this._buildFloorGrid(-100, 100, -100, 100, 10);
        this.axes = new THREE.AxesHelper(40);
    }

    _initToolMarker() {
        const geom = new THREE.ConeGeometry(2.5, 10, 12);
        geom.rotateX(-Math.PI / 2);
        geom.translate(0, 0, 5);

        this.toolMesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: 0xff6600 }));
        this.toolMesh2 = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: 0x24C7ED }));
        this.toolMesh2.visible = false;

        const wireGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
        this.wireLine = new THREE.Line(wireGeom, new THREE.LineBasicMaterial({ color: 0xff3333 }));
        this.wireLine.visible = false;

        this.scene.add(this.toolMesh, this.toolMesh2, this.wireLine);
    }

    updateToolPosition(wpos, mode = 'laser', axisCount = 3, foamSpanX = 500, mirrorFoamX = false) {
        if (!this.toolMesh) return;

        if (mode === 'printer' && Number.isFinite(wpos?.z)) {
            this.pathUniforms.uCurrentZ.value = Number(wpos.z);
        } else {
            this.pathUniforms.uCurrentZ.value = -9999.0;
        }

        if (mode === 'foam') {
            const xyX = mirrorFoamX ? foamSpanX : 0;
            const zaX = mirrorFoamX ? 0 : foamSpanX;
            const y1 = wpos.x || 0, z1 = wpos.y || 0;
            const y2 = axisCount >= 4 ? (wpos.a || 0) : y1;
            const z2 = axisCount >= 4 ? (wpos.z || 0) : z1;

            this.toolMesh.position.set(xyX, y1, z1);
            this.toolMesh.rotation.set(0, mirrorFoamX ? Math.PI / 2 : -Math.PI / 2, 0);

            this.toolMesh2.visible = true;
            this.toolMesh2.position.set(zaX, y2, z2);
            this.toolMesh2.rotation.set(0, mirrorFoamX ? -Math.PI / 2 : Math.PI / 2, 0);

            this.wireLine.visible = true;
            const attr = this.wireLine.geometry.attributes.position;
            attr.setXYZ(0, xyX, y1, z1);
            attr.setXYZ(1, zaX, y2, z2);
            attr.needsUpdate = true;
        } else {
            this.toolMesh.position.set(wpos.x || 0, wpos.y || 0, wpos.z || 0);
            this.toolMesh.rotation.set(0, 0, 0);
            this.toolMesh.material.color.setHex(mode === 'printer' ? 0x02f6ca : 0xff6600);
            this.toolMesh2.visible = false;
            this.wireLine.visible = false;
        }
        this.requestRender();
    }

    updateFromGcode(rawGcode, options = {}, fitAfter = false, onDone = null) {
        const jobId = ++this._parseJobId;
        this._pendingMeta = { options: { ...this._lastOptions, ...options }, fitAfter, onDone };
        this._worker.postMessage({
            jobId,
            rawGcode,
            mode: options.mode || 'laser',
            axisCount: options.axisCount || 3,
            fourthLetter: (options.fourthLetter || 'A').toUpperCase(),
            foamSpanX: Number(options.foamSpanX) > 0 ? Number(options.foamSpanX) : 500,
            mirrorFoamX: Boolean(options.mirrorFoamX)
        });
    }
    _applyBuffers({ positions, rowIndices, lineTypes, rowEndPositions }) {
        const { options, fitAfter, onDone } = this._pendingMeta || {};
        this._lastOptions = options || this._lastOptions;
        this._rowEndPositions = rowEndPositions || [];
        while (this.pathGroup.children.length > 0) {
            const c = this.pathGroup.children.pop();
            c.geometry?.dispose();
            if (c.material !== this.pathMaterial) {
                c.material?.map?.dispose();
                c.material?.dispose();
            }
        }
        const pathBox = new THREE.Box3();
        if (positions?.length > 0) {
            for (let i = 0; i < positions.length; i++) {
                if (!Number.isFinite(positions[i])) positions[i] = 0;
            }
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
            geom.setAttribute('aRowIndex', new THREE.BufferAttribute(rowIndices, 1));
            geom.setAttribute('aType', new THREE.BufferAttribute(lineTypes, 1));
            geom.computeBoundingBox();
            if (geom.boundingBox && Number.isFinite(geom.boundingBox.min.x)) {
                pathBox.copy(geom.boundingBox);
            }
            const lines = new THREE.LineSegments(geom, this.pathMaterial);
            lines.frustumCulled = false;
            this.pathGroup.add(lines);
        }
        this._pathBox = pathBox;
        const { mode, foamSpanX, mirrorFoamX, fourthLetter } = this._lastOptions;
        this._adaptGridToPath(pathBox, mode, foamSpanX);
        if (mode === 'foam') {
            this._addFoamTowerPlanes(pathBox, foamSpanX, mirrorFoamX, fourthLetter);
        }
        if (fitAfter) this.fitToPath();
        onDone?.();
        this.requestRender();
    }
    setProgressLine(targetRowIndex, moveTool = true) {
        this.pathUniforms.uCurrentRow.value = targetRowIndex == null ? -1.0 : Number(targetRowIndex);
        if (moveTool) {
            const { mode, axisCount, foamSpanX, mirrorFoamX } = this._lastOptions;
            let found = { x: 0, y: 0, z: 0, a: 0 };
            if (targetRowIndex != null && targetRowIndex >= 0 && this._rowEndPositions.length > 0) {
                let lo = 0, hi = this._rowEndPositions.length - 1;
                while (lo <= hi) {
                    const mid = (lo + hi) >> 1;
                    if (this._rowEndPositions[mid].rowIndex <= targetRowIndex) {
                        found = this._rowEndPositions[mid].wpos;
                        lo = mid + 1;
                    } else hi = mid - 1;
                }
            }
            this.updateToolPosition(found, mode, axisCount, foamSpanX, mirrorFoamX);
        } else {
            this.requestRender();
        }
    }
    _createLabelSprite(text, colorHex) {
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 64;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'rgba(26, 30, 36, 0.78)';
        ctx.strokeStyle = colorHex;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(6, 6, 116, 52, 8);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = colorHex;
        ctx.font = 'bold 34px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, 64, 33);
        const tex = new THREE.CanvasTexture(canvas);
        return new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    }
    _addFoamTowerPlanes(box, foamSpanX, mirrorFoamX, fourthLetter) {
        const step = this._gridStep || 10;
        const majStep = step * 5;
        const isMaj = (v) => Math.abs(Math.round(v / majStep) * majStep - v) < 1e-4;
        const isEmpty = !box || box.isEmpty() || !Number.isFinite(box.min.y);
        const minY = Math.floor((isEmpty ? -20 : Math.min(0, box.min.y) - step) / step) * step;
        const maxY = Math.ceil((isEmpty ? 120 : Math.max(50, box.max.y) + step) / step) * step;
        const minZ = Math.floor((isEmpty ? 0 : Math.min(0, box.min.z)) / step) * step;
        const maxZ = Math.ceil((isEmpty ? 100 : Math.max(50, box.max.z) + step) / step) * step;
        const sizeY = Math.max(step * 2, maxY - minY);
        const sizeZ = Math.max(step * 2, maxZ - minZ);
        const sc = Math.max(0.5, Math.min(1.4, Math.max(sizeY, sizeZ) / 220));
        const w = 22 * sc;
        const h = 11 * sc;
        const zeroHeightZ = Math.min(maxZ, Math.max(minZ, 0));
        const addPlane = (xPos, hex, css, vertLabel, horizLabel) => {
            const minorPts = [];
            const majorPts = [];
            for (let y = minY; y <= maxY + 1e-4; y += step) {
                if (Math.abs(y) > 1e-4) {
                    (isMaj(y) ? majorPts : minorPts).push(xPos, y, minZ, xPos, y, maxZ);
                }
            }
            for (let z = minZ; z <= maxZ + 1e-4; z += step) {
                if (Math.abs(z) > 1e-4) {
                    (isMaj(z) ? majorPts : minorPts).push(xPos, minY, z, xPos, maxY, z);
                }
            }
            const minorGeom = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(minorPts, 3));
            const minorGrid = new THREE.LineSegments(minorGeom, new THREE.LineBasicMaterial({ color: hex, transparent: true, opacity: 0.16 }));
            const majorGeom = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(majorPts, 3));
            const majorGrid = new THREE.LineSegments(majorGeom, new THREE.LineBasicMaterial({ color: hex, transparent: true, opacity: 0.42 }));
            const zeroPts = [];
            if (minY <= 0 && maxY >= 0) zeroPts.push(xPos, 0, minZ, xPos, 0, maxZ);
            if (minZ <= 0 && maxZ >= 0) zeroPts.push(xPos, minY, 0, xPos, maxY, 0);
            const zGeom = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(zeroPts, 3));
            const zeroAxes = new THREE.LineSegments(zGeom, new THREE.LineBasicMaterial({
                color: hex,
                transparent: true,
                opacity: 0.95,
                depthTest: false,
                depthWrite: false
            }));
            const bPts = [xPos,minY,minZ, xPos,maxY,minZ, xPos,maxY,minZ, xPos,maxY,maxZ, xPos,maxY,maxZ, xPos,minY,maxZ, xPos,minY,maxZ, xPos,minY,minZ];
            const bGeom = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(bPts, 3));
            const border = new THREE.LineSegments(bGeom, new THREE.LineBasicMaterial({ color: hex, transparent: true, opacity: 0.65 }));
            const spriteVert = this._createLabelSprite(vertLabel, css);
            spriteVert.scale.set(w, h, 1);
            spriteVert.position.set(xPos, minY, maxZ + h * 0.65);
            const spriteHoriz = this._createLabelSprite(horizLabel, css);
            spriteHoriz.scale.set(w, h, 1);
            spriteHoriz.position.set(xPos, maxY + w * 0.65, zeroHeightZ);
            this.pathGroup.add(minorGrid, majorGrid, zeroAxes, border, spriteVert, spriteHoriz);
        };
        addPlane(mirrorFoamX ? foamSpanX : 0, 0xff6600, '#ff6600', 'Y+', 'X+');
        addPlane(mirrorFoamX ? 0 : foamSpanX, 0x24C7ED, '#24C7ED', 'Z+', `${fourthLetter}+`);
    }
    _adaptGridToPath(box, mode, foamSpanX) {
        const step = 10;
        const isEmpty = !box || box.isEmpty() || !Number.isFinite(box.min.x);
        if (isEmpty) {
            return mode === 'foam'
                ? this._buildFloorGrid(-50, foamSpanX + 50, -100, 200, step)
                : this._buildFloorGrid(-100, 100, -100, 100, step);
        }
        const rMinX = Math.min(0, box.min.x);
        const rMaxX = mode === 'foam' ? Math.max(foamSpanX, box.max.x) : Math.max(0, box.max.x);
        const rMinY = Math.min(0, box.min.y);
        const rMaxY = Math.max(0, box.max.y);
        const maxSpan = Math.max(20, rMaxX - rMinX, rMaxY - rMinY);
        const m = step * 2;
        this._buildFloorGrid(
            Math.floor((rMinX - m) / step) * step, Math.ceil((rMaxX + m) / step) * step,
            Math.floor((rMinY - m) / step) * step, Math.ceil((rMaxY + m) / step) * step, step
        );
        if (this.axes) this.axes.scale.setScalar(Math.max(0.5, Math.min(3, maxSpan / 200)));
    }
    _buildFloorGrid(minX, maxX, minY, maxY, step) {
        this._gridStep = step;
        if (this.floorGrid) {
            this.scene.remove(this.floorGrid);
            this.floorGrid.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
        }
        const minor = [], major = [], majStep = step * 5;
        const isMaj = (v) => Math.abs(v) < 1e-4 || Math.abs(Math.round(v / majStep) * majStep - v) < 1e-4;
        for (let x = minX; x <= maxX + 1e-4; x += step) (isMaj(x) ? major : minor).push(x, minY, 0, x, maxY, 0);
        for (let y = minY; y <= maxY + 1e-4; y += step) (isMaj(y) ? major : minor).push(minX, y, 0, maxX, y, 0);
        this.floorGrid = new THREE.Group();
        if (minor.length) this.floorGrid.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(minor, 3)), new THREE.LineBasicMaterial({ color: 0x262b34 })));
        if (major.length) this.floorGrid.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(major, 3)), new THREE.LineBasicMaterial({ color: 0x3b4252 })));
        this.scene.add(this.floorGrid);
    }
    fitToPath() {
        const box = this._pathBox;
        const isEmpty = !box || box.isEmpty() || !Number.isFinite(box.min.x);
        const c = isEmpty ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
        const s = isEmpty ? new THREE.Vector3(200, 200, 100) : box.getSize(new THREE.Vector3());
        const maxDim = Math.max(s.x, s.y, s.z, 30);
        const dist = maxDim * 1.6;
        this.controls.target.copy(c);
        if (this.viewPreset === 'top') {
            this.camera.up.set(0, 1, 0);
            this.camera.position.set(c.x, c.y, c.z + dist);
            this.orthoHalfHeight = Math.max(s.y, s.x * 0.65, 25) * 0.65;
        } else if (this.viewPreset === 'front') {
            this.camera.up.set(0, 0, 1);
            this.camera.position.set(c.x, c.y - dist, c.z);
            this.orthoHalfHeight = Math.max(s.z, s.x * 0.65, 25) * 0.65;
        } else if (this.viewPreset === 'side') {
            this.camera.up.set(0, 0, 1);
            this.camera.position.set(c.x + dist, c.y, c.z);
            this.orthoHalfHeight = Math.max(s.z, s.y * 0.65, 25) * 0.65;
        } else if (this.viewPreset === 'side-left') {
            this.camera.up.set(0, 0, 1);
            this.camera.position.set(c.x - dist, c.y, c.z);
            this.orthoHalfHeight = Math.max(s.z, s.y * 0.65, 25) * 0.65;
        } else {
            this.camera.up.set(0, 0, 1);
            this.camera.position.set(
                c.x - dist * 0.95,
                c.y - dist * 0.75,
                c.z + dist * 0.55
            );
            this.orthoHalfHeight = maxDim * 0.7;
        }
        if (this.projectionMode === 'orthographic') this._updateOrthoFrustum();
        this.camera.lookAt(c);
        this.controls.update();
        this.requestRender();
    }
    _initResizeObserver() {
        this.resizeObserver = new ResizeObserver(() => {
            if (!this.container || !this.renderer) return;
            const w = this.container.clientWidth, h = this.container.clientHeight;
            if (!w || !h) return;
            this.perspCamera.aspect = w / h;
            this.perspCamera.updateProjectionMatrix();
            this._updateOrthoFrustum();
            this.renderer.setSize(w, h);
            this.requestRender();
        });
        this.resizeObserver.observe(this.container);
    }
    dispose() {
        if (this._rafId !== null) cancelAnimationFrame(this._rafId);
        this._worker?.terminate();
        this.pathMaterial?.dispose();
        this.resizeObserver?.disconnect();
        this.controls?.dispose();
        this.renderer?.dispose();
    }
}
