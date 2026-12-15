import { CncController } from './CNC/CncController.js';
import ace from 'ace-builds';
import 'ace-builds/src-noconflict/theme-github_dark';
import 'ace-builds/src-noconflict/mode-gcode';

window.ace = ace;
export let cncController = null;

export function doOnLoad() {
    cncController = new CncController('FrameCNC_Control', { mode: 'laser', maxPowerS: 1000 });
}
