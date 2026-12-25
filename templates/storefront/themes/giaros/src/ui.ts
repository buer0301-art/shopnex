const ANNOUNCEMENT_KEY = 'giaros-announcement-closed'
const announcement = document.querySelector<HTMLElement>('[data-announcement]')
if (announcement) {
  const id = announcement.dataset.announcement!
  try {
    if (localStorage.getItem(ANNOUNCEMENT_KEY) === id) announcement.remove()
  } catch {
    // ignore
  }
  const slides = [...announcement.querySelectorAll<HTMLElement>('[data-announcement-slide]')]
  if (slides.length > 1) {
    let current = 0
    let paused = false
    announcement.addEventListener('mouseenter', () => (paused = true))
    announcement.addEventListener('mouseleave', () => (paused = false))
    setInterval(
      () => {
        if (paused) return
        slides[current]!.hidden = true
        current = (current + 1) % slides.length
        slides[current]!.hidden = false
      },
      Number(announcement.dataset.speed || 5) * 1000,
    )
  }
  announcement.querySelector('[data-announcement-close]')?.addEventListener('click', () => {
    announcement.remove()
    try {
      localStorage.setItem(ANNOUNCEMENT_KEY, id)
    } catch {
      // ignore
    }
  })
}

// Live countdown timer for Giaros flash-deal banners
for (const timer of document.querySelectorAll<HTMLElement>('[data-countdown]')) {
  const raw = timer.dataset.countdown?.trim()
  const parsed = raw ? Date.parse(raw) : NaN
  const target = Number.isFinite(parsed) && parsed > Date.now() ? parsed : Date.now() + 3 * 86_400_000 + 7 * 3_600_000
  const pad = (n: number) => String(Math.max(0, Math.floor(n))).padStart(2, '0')
  const tick = () => {
    const diff = Math.max(0, target - Date.now())
    const d = timer.querySelector('[data-cd-days]')
    const h = timer.querySelector('[data-cd-hours]')
    const m = timer.querySelector('[data-cd-mins]')
    const s = timer.querySelector('[data-cd-secs]')
    if (d) d.textContent = pad(diff / 86_400_000)
    if (h) h.textContent = pad((diff % 86_400_000) / 3_600_000)
    if (m) m.textContent = pad((diff % 3_600_000) / 60_000)
    if (s) s.textContent = pad((diff % 60_000) / 1000)
  }
  tick()
  setInterval(tick, 1000)
}

document.querySelector<HTMLSelectElement>('[data-sort]')?.addEventListener('change', (e) => {
  const url = new URL((e.target as HTMLSelectElement).value, location.href)
  if (url.origin === location.origin) location.href = url.href
})

for (const tabs of document.querySelectorAll<HTMLElement>('[data-tabs]')) {
  tabs.addEventListener('click', (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')
    if (!tab) return
    tabs.querySelectorAll<HTMLElement>('[data-tab]').forEach((t) => t.setAttribute('aria-selected', String(t === tab)))
    tabs
      .querySelectorAll<HTMLElement>('[data-panel]')
      .forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== tab.dataset.tab))
  })
}
