import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const AVISO =
  '/*! © 2026 MD Castro Consultoria Ltda (MC Castro). Todos os direitos reservados. ' +
  'Software protegido pelas Leis 9.609/98 e 9.610/98. Proibido copiar, descompilar ou fazer ' +
  'engenharia reversa. Termos: https://hub.mccastro.com.br/termos */';

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [react()],
      build: {
        // Nunca publicar o mapa do código: entregaria o fonte original legível.
        sourcemap: false,
        rollupOptions: { output: { banner: AVISO } },
      },
      define: {
        'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),
        'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY)
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
