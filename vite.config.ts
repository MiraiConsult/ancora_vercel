import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const AVISO =
  '/*! © 2026 MD Castro Consultoria Ltda (MC Castro). Todos os direitos reservados. ' +
  'Software protegido pelas Leis 9.609/98 e 9.610/98. Proibido copiar, descompilar ou fazer ' +
  'engenharia reversa. Termos: https://hub.mccastro.com.br/termos */';

export default defineConfig({
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  plugins: [react()],
  build: {
    // Nunca publicar o mapa do código: entregaria o fonte original legível.
    sourcemap: false,
    rollupOptions: {
      output: {
        banner: AVISO,
        // Bibliotecas grandes em arquivos próprios: mudam pouco, então o
        // navegador reaproveita o que já baixou a cada publicação.
        manualChunks: {
          graficos: ['recharts'],
          planilha: ['xlsx'],
          supabase: ['@supabase/supabase-js'],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
