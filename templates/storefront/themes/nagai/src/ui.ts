const ANNOUNCEMENT_KEY = 'nagai-announcement-closed'
const announcement = document.querySelector<HTMLElement>('[data-announcement]')
if (announcement) {
  const id = announcement.dataset.announcement!
  try {
    if (localStorage.getItem(ANNOUNCEMENT_KEY) === id) announcement.remove()
  } catch {
    // ignore storage errors
  }
  const slides = [...announcement.querySelectorAll<HTMLElement>('[data-announcement-slide]')]
  if (slides.length > 1) {
    let current = 0
    let paused = false
    announcement.addEventListener('mouseenter', () => (paused = true))
    announcement.addEventListener('mouseleave', () => (paused = false))
    announcement.addEventListener('focusin', () => (paused = true))
    announcement.addEventListener('focusout', () => (paused = false))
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
      // ignore storage errors
    }
  })
}

for (const carousel of document.querySelectorAll<HTMLElement>('[data-carousel]')) {
  const track = carousel.querySelector<HTMLElement>('[data-carousel-track]')!
  const step = (direction: number) => {
    const card = track.firstElementChild as HTMLElement | null
    const gap = parseFloat(getComputedStyle(track).columnGap) || 0
    track.scrollBy({ left: direction * ((card?.offsetWidth ?? track.clientWidth) + gap), behavior: 'smooth' })
  }
  carousel.querySelector('[data-carousel-prev]')?.addEventListener('click', () => step(-1))
  carousel.querySelector('[data-carousel-next]')?.addEventListener('click', () => step(1))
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
