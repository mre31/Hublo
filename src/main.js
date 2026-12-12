import {
  createElement, Activity, ArrowUpRight, Box, Check, ChevronDown, ChevronRight,
  Copy, Download, Folder, Globe, Maximize, Menu, Monitor, Play, Plus, Settings, SquareTerminal, X,
} from 'lucide'

const icons = {
  Activity, ArrowUpRight, Box, Check, ChevronDown, ChevronRight, Copy, Download, Folder,
  Globe, Maximize, Menu, Monitor, Play, Plus, Settings, SquareTerminal, X,
}
const $ = selector => document.querySelector(selector)
const all = selector => document.querySelectorAll(selector)
for (const el of all('[data-icon]')) {
  el.replaceWith(createElement(icons[el.dataset.icon], { 'aria-hidden': 'true' }))
}

const captions = {
  desktop: {
    tr: 'Sık kullandığınız uygulamaları gruplandırın, çalışma durumlarını masaüstünden takip edin.',
    en: 'Group your favorite apps and check their status right from the desktop.',
  },
  files: {
    tr: 'Dosyalarınızı yükleyin, arayın ve önizleyin. USB disklerinize ve ağ paylaşımlarınıza aynı pencereden erişin.',
    en: 'Upload, search and preview files. Access USB drives and network shares in the same window.',
  },
  docker: {
    tr: 'Konteynerleri başlatın, durdurun veya güncelleyin. Sorun çıktığında günlükleri canlı izleyin.',
    en: 'Start, stop and update containers. Follow live logs to find out what went wrong.',
  },
  usage: {
    tr: 'İşlemci, bellek ve ağ kullanımını izleyin. Hangi konteynerin ne kadar kaynak tükettiğini görün.',
    en: 'Monitor CPU, memory and network activity. See how much each container uses.',
  },
  terminal: {
    tr: 'Ayrı bir SSH oturumu açmadan tarayıcınızda hublo kullanıcısı olarak komut çalıştırın.',
    en: 'Run commands as the hublo user in your browser without opening a separate SSH session.',
  },
  settings: {
    tr: 'Duvar kâğıdınızı ve masaüstü araçlarınızı seçin. Disk sağlığını kontrol edin ve güncellemeleri yükleyin.',
    en: 'Choose a wallpaper and widgets. Check disk health and install Hublo updates.',
  },
}

const screens = all('[data-screen]')
let lang = document.documentElement.lang
let screen = 'desktop'
function showScreen(next) {
  screen = next
  for (const button of screens) button.setAttribute('aria-pressed', button.dataset.screen === screen)
  $('.preview img').src = `${import.meta.env.BASE_URL}images/${screen}-${lang}.webp`
  $('.caption').textContent = captions[screen][lang]
}
for (const button of screens) {
  button.addEventListener('click', () => showScreen(button.dataset.screen))
}

const menu = $('.menu-toggle')
const languages = $('.language-toggle')
const languageList = $('#languages')
function toggle(button, open) {
  button.setAttribute('aria-expanded', open)
  if (button === menu) $('#nav').classList.toggle('open', open)
  if (button === languages) languageList.hidden = !open
}
for (const button of [menu, languages]) {
  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true'
    toggle(button, open)
    if (button === menu && open) $('#nav a').focus()
  })
  document.addEventListener('click', event => {
    if (!button.contains(event.target)) toggle(button, false)
  })
  document.addEventListener('focusin', event => {
    const panel = button === menu ? $('#nav') : languageList
    if (event.target !== button && !panel.contains(event.target) && button.getAttribute('aria-expanded') === 'true') {
      toggle(button, false)
    }
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') {
      toggle(button, false)
      button.focus()
    }
  })
}

const translatedText = all('[data-tr]')
const translatedLabels = all('[data-tr-label]')
const description = $('meta[name="description"]')
for (const el of translatedText) el.dataset.en = el.textContent
for (const el of translatedLabels) el.dataset.enLabel = el.getAttribute('aria-label')
description.dataset.enContent = description.content

function setLanguage(nextLang) {
  lang = nextLang === 'tr' ? 'tr' : 'en'
  document.documentElement.lang = lang
  for (const el of translatedText) el.textContent = el.dataset[lang]
  for (const el of translatedLabels) el.setAttribute('aria-label', el.dataset[lang + 'Label'])
  description.content = description.dataset[lang + 'Content']
  $('.language-toggle span').textContent = lang.toUpperCase()
  for (const option of languageList.children) option.setAttribute('aria-pressed', option.lang === lang)
  showScreen(screen)
}
for (const option of languageList.children) {
  option.addEventListener('click', () => {
    setLanguage(option.lang)
    languages.focus()
    try { localStorage.setItem('hublo.language', lang) } catch { /* Private browsing */ }
  })
}
let initialLanguage
try { initialLanguage = localStorage.getItem('hublo.language') } catch { /* Private browsing */ }
setLanguage(initialLanguage)

const dialog = $('dialog')
for (const button of all('[data-demo]')) {
  button.addEventListener('click', () => {
    const frame = document.createElement('iframe')
    frame.title = $('#demo-title').textContent
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
    const active = button.classList.contains('preview') ? screen : 'desktop'
    frame.src = `${import.meta.env.BASE_URL}demo/index.html?lang=${lang}#${active}`
    frame.addEventListener('load', () => {
      const doc = frame.contentDocument
      doc.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !doc.querySelector('[role="dialog"]') && !event.defaultPrevented) {
          dialog.close()
        }
      })
    })
    dialog.append(frame)
    dialog.showModal()
  })
}
$('.close').addEventListener('click', () => dialog.close())
dialog.addEventListener('close', () => dialog.querySelector('iframe')?.remove())

let resetCopy
$('.copy').addEventListener('click', async () => {
  const code = $('pre code')
  const status = $('.copy span')
  try {
    await navigator.clipboard.writeText(code.textContent)
    status.textContent = lang === 'tr' ? 'Kopyalandı' : 'Copied'
  } catch {
    const range = document.createRange()
    range.selectNodeContents(code)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    status.textContent = lang === 'tr' ? 'Seçildi, elle kopyalayın' : 'Selected, copy manually'
  }
  clearTimeout(resetCopy)
  resetCopy = setTimeout(() => { status.textContent = status.dataset[lang] }, 2800)
})

$('.footer-meta span').textContent = new Date().getFullYear()

if ('IntersectionObserver' in window) {
  const footerArt = $('.footer-art')
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return
    footerArt.classList.add('revealed')
    observer.disconnect()
  }, { threshold: 0.15 })

  observer.observe(footerArt)
}
