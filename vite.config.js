// vite.config.js
import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

function copyCncAssetsPlugin() {
    return {
        name: 'copy-cnc-assets',
        closeBundle() {
            const fontSrc = fs.existsSync('public/font') ? 'public/font' : (fs.existsSync('font') ? 'font' : null);
            if (fontSrc) {
                fs.cpSync(fontSrc, 'dist/font', { recursive: true });
                fs.cpSync(fontSrc, 'dist/public/font', { recursive: true });
            }

            const htmlFiles = ['js/CNC/cncUnifiedPanel.html', 'js/CNC/configPanel.html'];
            for (const file of htmlFiles) {
                if (fs.existsSync(file)) {
                    const name = path.basename(file);
                    fs.copyFileSync(file, path.join('dist', name));
                    if (fs.existsSync('dist/assets')) {
                        fs.copyFileSync(file, path.join('dist/assets', name));
                    }
                }
            }
        }
    };
}

export default defineConfig({
    base: './',
    plugins: [copyCncAssetsPlugin()],
    server: {
        host: true,
        port: 5179,
    },
    build: {
        outDir: 'dist',
        assetsDir: 'assets'
    },
    preview: {
        host: true,
        port: 4179,
    },
});
