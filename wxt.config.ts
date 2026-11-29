import { defineConfig } from 'wxt';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  vite: () => ({
    plugins: [react(), tailwindcss()],
  }),
  manifest: {
    name: 'Crunchyroll Auto Skip',
    description: 'Automatically skips recaps, intros, credits, previews, and promos on Crunchyroll.',
    version: '1.0.0',
    permissions: ['storage', 'scripting'],
    host_permissions: ['https://*.crunchyroll.com/*'],
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'self'; font-src 'self' https://fonts.gstatic.com",
    },
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'Crunchyroll Auto Skip',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
  },
});
