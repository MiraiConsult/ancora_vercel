/*! © 2026 MD Castro Consultoria Ltda (MC Castro) — CNPJ 60.221.524/0001-34.
 * Todos os direitos reservados. Software protegido pelas Leis 9.609/98 e 9.610/98.
 * Uso sujeito aos Termos de Uso: https://hub.mccastro.com.br/termos
 * É proibido copiar, descompilar ou fazer engenharia reversa deste sistema. */
(function () {
  'use strict'
  if (window.__mcProtecao) return
  window.__mcProtecao = true

  var TERMOS = 'https://hub.mccastro.com.br/termos'
  var PRIVACIDADE = 'https://hub.mccastro.com.br/privacidade'

  // Campo de digitação continua com o menu do navegador (colar, corretor).
  function editavel(el) {
    if (!el || !el.closest) return false
    return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
  }

  document.addEventListener(
    'contextmenu',
    function (e) {
      if (!editavel(e.target)) e.preventDefault()
    },
    true,
  )

  document.addEventListener(
    'keydown',
    function (e) {
      var k = (e.key || '').toLowerCase()
      var mod = e.ctrlKey || e.metaKey
      var bloqueia =
        k === 'f12' ||
        // Ferramentas do desenvolvedor: Ctrl+Shift+I/J/C e, no Mac, Cmd+Option+I/J/C
        (mod && (e.shiftKey || e.altKey) && (k === 'i' || k === 'j' || k === 'c')) ||
        // Ver código-fonte e salvar a página
        (mod && !e.shiftKey && (k === 'u' || k === 's'))
      if (bloqueia) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
    true,
  )

  // Arrastar imagem e logo para fora da página.
  document.addEventListener(
    'dragstart',
    function (e) {
      if (e.target && e.target.tagName === 'IMG') e.preventDefault()
    },
    true,
  )

  try {
    console.log(
      '%cPare!',
      'color:#c0392b;font-size:32px;font-weight:700;font-family:sans-serif',
    )
    console.log(
      '%cEste sistema é propriedade da MC Castro (MD Castro Consultoria Ltda). ' +
        'Copiar, inspecionar para extrair código ou telas e fazer engenharia reversa são proibidos ' +
        'pelos Termos de Uso e pelas Leis 9.609/98 e 9.610/98. Os acessos são registrados.\n' +
        TERMOS,
      'font-size:14px;font-family:sans-serif',
    )
  } catch (_) {}

  // Aviso de propriedade no fim da página. Fora do telão (/tv) e de página impressa.
  function rodape() {
    if (document.getElementById('mc-rodape-termos')) return
    if (/^\/tv(\/|$)/.test(location.pathname)) return
    var p = document.createElement('div')
    p.id = 'mc-rodape-termos'
    p.setAttribute(
      'style',
      'text-align:center;font:12px/1.5 system-ui,-apple-system,sans-serif;color:#8a94a6;padding:14px 12px 18px;',
    )
    p.innerHTML =
      '© ' + new Date().getFullYear() + ' MC Castro · uso sujeito aos ' +
      '<a href="' + TERMOS + '" target="_blank" rel="noopener" style="color:inherit">Termos de Uso</a> e à ' +
      '<a href="' + PRIVACIDADE + '" target="_blank" rel="noopener" style="color:inherit">Política de Privacidade</a>'
    var css = document.createElement('style')
    css.textContent = '@media print{#mc-rodape-termos{display:none}}'
    document.head.appendChild(css)
    document.body.appendChild(p)
  }
  if (document.body) rodape()
  else document.addEventListener('DOMContentLoaded', rodape)
})()
