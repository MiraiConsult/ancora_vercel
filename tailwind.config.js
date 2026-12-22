/** Tema da MirAI. Era configurado dentro do index.html, para o Tailwind do CDN. */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Paleta da Mirai (guia de marca). O nome "mcsystem" ficou por
        // compatibilidade: são centenas de classes pelo sistema.
        mcsystem: {
          900: '#101510', // painel escuro (menu lateral)
          800: '#1c241c', // hover sobre o escuro
          700: '#2f6f0b', // verde escuro, texto pequeno sobre claro
          600: '#3c8d10', // verde da marca, texto e linhas
          500: '#3c8d10', // ação principal (aguenta texto branco)
          400: '#4fa61a', // hover da ação principal
          300: '#9fd46b',
          200: '#cfe8b4',
          100: '#eef5e4', // fundo alternativo
          50: '#f6faf1',  // fundo principal
        },
        // Lime de destaque: sempre com texto escuro por cima, nunca branco.
        mirai: {
          lime: '#84e80e',
          ink: '#0c140c',
          ink2: '#38453a',
          muted: '#5e6c61',
          panel: '#101510',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        display: ['Space Grotesk', 'Inter', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
