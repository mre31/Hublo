// Build the real mock UI in a disposable directory, leaving the Hublo checkout untouched.
import { cpSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync, rmSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

const source = resolve(process.argv[2] || '../Projects/hublo')
const web = join(source, 'web')
const demo = resolve('public/demo')
const staging = mkdtempSync(join(tmpdir(), 'hublo-web-'))

function patch(file, search, replacement) {
  const path = join(staging, 'src', file)
  const original = readFileSync(path, 'utf8')
  const updated = original.replace(search, replacement)
  if (updated === original) throw Error('Hublo changed, check ' + file)
  writeFileSync(path, updated)
}

try {
  for (const file of ['src', 'index.html', 'package.json', 'vite.config.ts', 'mock-public']) {
    cpSync(join(web, file), join(staging, file), {recursive: true})
  }
  symlinkSync(join(web, 'node_modules'), join(staging, 'node_modules'), 'dir')
  const demoHtml = join(staging, 'index.html')
  writeFileSync(demoHtml, readFileSync(demoHtml, 'utf8')
    .replace(/(<html\b[^>]*\blang=)"[^"]*"/, '$1"en"')
    .replace('</head>', `  <script>
      if (new URLSearchParams(location.search).get('lang') === 'tr') {
        document.documentElement.lang = 'tr'
      }
    </script>
  </head>`))
  // MemoryRouter keeps the host page's history clean and works on static hosts.
  patch('main.tsx', /BrowserRouter/g, 'MemoryRouter')
  patch('main.tsx', '<MemoryRouter>', `<MemoryRouter initialEntries={[{
    files: '/files', docker: '/apps?tab=containers', usage: '/live-usage',
    terminal: '/terminal', settings: '/settings'
  }[location.hash.slice(1)] || '/']}>`)
  patch('api/mock/store.ts', "navigator.language.toLowerCase().startsWith('tr')", "new URLSearchParams(location.search).get('lang') === 'tr'")
  patch('api/mock/store.ts', /'\/mock-wallpapers\//g, "'./mock-wallpapers/")
  // Start with healthy sample devices and let Hublo localize app categories.
  patch('api/mock/store.ts', /category: '[a-zA-Z]+',/g, "category: '',")
  patch('api/mock/store.ts', /status: 'warning'/g, "status: 'ok'")
  patch('api/mock/store.ts', /reallocatedSectors: 8/, "reallocatedSectors: 0")
  patch('api/mock/store.ts', /findings: \[\{ code: 'reallocated_sectors'.+?\]/, 'findings: []')
  patch('api/mock/store.ts', /status: 'down', latencyMs: null, httpStatus: null/, "status: 'up', latencyMs: 6, httpStatus: 200")
  patch('api/client.ts', /localStorage/g, 'sessionStorage')
  // The surrounding demo viewer already labels the sample data.
  patch('App.tsx', /<DemoBadge \/>/g, 'null')
  // The demo shortcuts point to fictitious LAN services. Explain them locally.
  patch('main.tsx', 'const queryClient =', `
    function explainShortcut() {
      const message = new URLSearchParams(location.search).get('lang') === 'tr'
        ? 'Örnek sunucudaki uygulamalar demo modunda açılamaz.'
        : 'Apps on the sample server cannot be opened in demo mode.'
      let notice = document.getElementById('shortcut-message')
      if (notice) notice.remove()
      notice = document.createElement('div')
      notice.id = 'shortcut-message'
      notice.setAttribute('role','status')
      notice.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:max-content;max-width:95%;background:#12291f;color:white;padding:12px 18px;border-radius:14px;z-index:9999;text-align:center'
      notice.textContent = message
      document.body.append(notice)
      setTimeout(() => notice.remove(), 3200)
    }
    document.addEventListener('click', event => {
      if (event.target.closest('a[target="_blank"]')) {
        event.preventDefault()
        explainShortcut()
      }
    }, true)
    window.open = explainShortcut
    const queryClient =`)
  const store = readFileSync(join(staging,'src/api/mock/store.ts'), 'utf8')
  const icons = [...store.matchAll(/kind: 'dashboard', value: '([\w-]+)'/g)].map(match => match[1])
  const directory = join(staging, 'mock-public/icons')
  mkdirSync(directory)
  const paths = {}
  for (const icon of icons) {
    for (const ext of ['svg','png']) {
      const name = icon+'.'+ext
      const url = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/'+ext+'/'+name
      try {
        execFileSync('curl',['-fsSL','--max-time','15',url,'-o',join(directory,name)])
        paths[icon] = './icons/' + name
        break
      } catch { if (ext === 'png') throw Error('Missing icon for '+icon) }
    }
  }
  patch('lib/format.ts', /return `https:\/\/cdn.jsdelivr.net.*;/, 'return '+JSON.stringify(paths)+'[clean] || "";')
  execFileSync(join(web,'node_modules/.bin/vite'),['build','--base','./'], {
    cwd: staging, env: {...process.env,VITE_MOCK:'1'}, stdio: 'inherit'
  })
  rmSync(demo, {recursive:true,force:true})
  cpSync(join(staging,'dist-mock'),demo,{recursive:true})
  cpSync(join(source,'LICENSE'),join(demo,'LICENSE.txt'))
} finally {
  rmSync(staging,{recursive:true,force:true})
}
