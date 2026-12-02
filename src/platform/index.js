// Elige la plataforma: Electron (escritorio) o web (navegador y base de iOS).
import { createElectronPlatform } from './electron.js';
import { createWebPlatform } from './web.js';

export const platform = window.api ? createElectronPlatform() : createWebPlatform();
