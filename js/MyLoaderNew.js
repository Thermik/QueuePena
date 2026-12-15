import { TTFLoader } from 'three/addons';
import { FontLoader } from 'three/addons';

const fontFiles_json = [
];

const fontFiles = [
    './public/font/GOTHIC.TTF',
    './public/font/Manrope-Light.ttf',
    './public/font/Gilroylight.ttf',
    './public/font/Montserrat-Light.ttf',
    './public/font/Prosto.ttf',
    './public/font/GOST_type_A.ttf',
];

const allFontFiles = [...fontFiles, ...fontFiles_json];
const allLoadedFonts = [];
window.loadedFonts = allLoadedFonts;

export async function preloadAndPrepareFonts() {
    const fontLoader = new FontLoader();
    const ttfLoader = new TTFLoader();

    const fontPromises = allFontFiles.map(file => {
        // Получаем чистое имя файла, например "Manrope-Light-Regular" или "Manrope-Light"
        const rawName = file.split('/').pop().split('.')[0];
        // Упрощаем имя: если файл называется "Manrope-Light-Regular" или "Gilroylight", базовое семейство все равно будет "Manrope-Light"
        const fontName = rawName.split('-')[0];
        const isJson = file.endsWith('.json');

        return new Promise(async (resolve, reject) => {
            if (isJson) {
                try {
                    fontLoader.load(file, (THREEFontObject) => {
                        allLoadedFonts.push(THREEFontObject);
                        resolve();
                    }, undefined, (error) => {
                        reject(new Error(`Failed to load JSON font: ${file}. Error: ${error.message}`));
                    });
                } catch (jsonError) {
                    reject(new Error(`Error processing JSON font "${fontName}": ${jsonError.message}`));
                }
                return;
            }

            try {
                // ДОБАВЛЕНО: Принудительно регистрируем шрифт в глобальном документе браузера для HTML5 Canvas
                const fontFace = new FontFace(fontName, `url(${file})`);
                await fontFace.load();
                document.fonts.add(fontFace); // Теперь браузер и Canvas 100% знают имя 'Manrope-Light'


                // Загрузка для геометрии THREE
                ttfLoader.load(file, (json) => {
                    try {
                        const THREEFontObject = fontLoader.parse(json);
                        allLoadedFonts.push(THREEFontObject);
                        resolve();
                    } catch (parseError) {
                        reject(new Error(`Failed to parse font: ${file}. Error: ${parseError.message}`));
                    }
                }, undefined, (error) => {
                    reject(new Error(`Failed to load font for THREE.Font: ${file}. Error: ${error.message}`));
                });

            } catch (error) {
                reject(new Error(`Failed to register native FontFace or Troika for "${fontName}": ${error.message}`));
            }
        });
    });

    try {
        await Promise.all(fontPromises);
        // Дополнительное ожидание, гарантирующее, что браузер применил добавленные шрифты в DOM
        await document.fonts.ready;
        return { all: allLoadedFonts };
    } catch (error) {
        console.error('Error during font preloading:', error);
        throw error;
    }
}

function initializeApplication() {
    return new Promise(async (resolve, reject) => {
        try {
            await preloadAndPrepareFonts();
            resolve();
        } catch (error) {
            console.error('Application initialization failed during font preloading:', error);
            reject(error);
        }
    });
}

initializeApplication()
    .then(async () => {
        console.log("-> Fonts preloaded. Now importing main script.");
        try {
            const module = await import('./mainQueuePena.js');
            if (typeof module.doOnLoad === 'function') {
                module.doOnLoad();
                console.log("-> doOnLoad function executed.");
            } else {
                console.warn("doOnLoad function is not exported from ./mainQueuePena.js");
            }
            console.log("-> Application setup complete.");
        } catch (importError) {
            console.error('Failed to load or execute mainQueuePena.js:', importError);
        }
    })
    .catch(error => {
        console.error("An error occurred during application startup:", error);
    });


