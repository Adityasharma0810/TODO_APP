import {defineConfig} from '@playwright/test';
export default defineConfig({
 testDir:'tests',workers:1,outputDir:'.verify/results',
 use:{channel:'msedge',baseURL:'http://127.0.0.1:4173',viewport:{width:900,height:740}},
 webServer:{command:'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',url:'http://127.0.0.1:4173'}
});
