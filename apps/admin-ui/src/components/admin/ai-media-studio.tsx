// AI Visual & Media Studio: product photo retouching (white background, lifestyle scene swap, enhance, outpaint),
// two-step controllable in-image text translation (OCR + editable review + in-place redraw), and promotional banners.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { LanguagesIcon, PlusIcon, SparklesIcon, Trash2Icon, Wand2Icon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { AI_ASPECT_RATIOS, AI_BANNER_MODES, AI_RETOUCH_MODES } from '@shopnex/ai/contract'
import { useAiProviders } from '@/components/admin/ai-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { orpc } from '@/lib/orpc'

type Tab = 'retouch' | 'translate' | 'banner'
type RetouchMode = (typeof AI_RETOUCH_MODES)[number]
type AspectRatio = (typeof AI_ASPECT_RATIOS)[number]
type BannerMode = (typeof AI_BANNER_MODES)[number]

const SCENE_PRESETS = [
  'Minimalist sunlit Scandinavian tabletop',
  'Outdoor mountain trail with natural morning light',
  'Luxury travertine marble podium with soft studio shadows',
  'Cozy warm wooden desk lifestyle setting',
]

const TARGET_LANGUAGES = [
  'English',
  'Japanese (日本語)',
  'German (Deutsch)',
  'French (Français)',
  'Spanish (Español)',
  'Korean (한국어)',
  'Simplified Chinese (简体中文)',
]

export function AiMediaStudioDialog({
  sourceImageUrl,
  productId,
  defaultTab,
  trigger,
  onInsert,
  onReplace,
}: {
  sourceImageUrl?: string
  productId?: string
  defaultTab?: Tab
  trigger?: ReactNode
  onInsert: (url: string) => void | Promise<void>
  onReplace?: (url: string) => void | Promise<void>
}) {
  const anyTextAi = useAiProviders('product.description')
  const mediaStatus = useQuery({ ...orpc.admin.ai.media.status.queryOptions(), staleTime: 60_000 })
  const queryClient = useQueryClient()

  const initialTab: Tab = defaultTab ?? (sourceImageUrl ? 'retouch' : 'banner')
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>(initialTab)
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null)

  // Retouch state
  const [retouchMode, setRetouchMode] = useState<RetouchMode>('white_bg')
  const [scenePreset, setScenePreset] = useState(SCENE_PRESETS[0]!)
  const [retouchRatio, setRetouchRatio] = useState<AspectRatio>('16:9')
  const [retouchNotes, setRetouchNotes] = useState('')

  // Image translation state
  const [targetLang, setTargetLang] = useState('English')
  const [segments, setSegments] = useState<{ original: string; translated: string }[]>([])
  const [translateNotes, setTranslateNotes] = useState('')

  // Banner state
  const [bannerPrompt, setBannerPrompt] = useState('')
  const [bannerRatio, setBannerRatio] = useState<AspectRatio>('16:9')
  const [bannerMode, setBannerMode] = useState<BannerMode>('clean_backdrop')
  const [headline, setHeadline] = useState('')
  const [subheadline, setSubheadline] = useState('')
  const [useSourceAsRef, setUseSourceAsRef] = useState(Boolean(sourceImageUrl))

  useEffect(() => {
    if (open) {
      setTab(defaultTab ?? (sourceImageUrl ? 'retouch' : 'banner'))
      setUseSourceAsRef(Boolean(sourceImageUrl))
      setGeneratedUrl(null)
    }
  }, [open, defaultTab, sourceImageUrl])

  const retouchMut = useMutation(orpc.admin.ai.media.retouch.mutationOptions())
  const detectTextMut = useMutation(orpc.admin.ai.media.detectText.mutationOptions())
  const translateMut = useMutation(orpc.admin.ai.media.translate.mutationOptions())
  const bannerMut = useMutation(orpc.admin.ai.media.banner.mutationOptions())

  const isBusy =
    retouchMut.isPending || detectTextMut.isPending || translateMut.isPending || bannerMut.isPending

  // Hide completely when AI is turned off across the entire shop
  if (anyTextAi.length === 0 && !mediaStatus.data?.available) return null

  const visualReady = Boolean(mediaStatus.data?.available)

  const afterGenerated = async (url: string) => {
    setGeneratedUrl(url)
    await queryClient.invalidateQueries({ queryKey: orpc.admin.files.key() })
  }

  const runRetouch = async () => {
    if (!sourceImageUrl) return
    try {
      const res = await retouchMut.mutateAsync({
        imageUrl: sourceImageUrl,
        mode: retouchMode,
        ...(retouchMode === 'scene' && { scenePreset }),
        ...(retouchMode === 'expand' && { aspectRatio: retouchRatio }),
        ...(retouchNotes.trim() && { instructions: retouchNotes.trim() }),
        productId,
      })
      await afterGenerated(res.url)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Retouch failed')
    }
  }

  const runDetectText = async () => {
    if (!sourceImageUrl) return
    try {
      const res = await detectTextMut.mutateAsync({
        imageUrl: sourceImageUrl,
        targetLanguage: targetLang,
      })
      setSegments(res.segments)
      if (res.segments.length === 0) {
        toast.info('No visible overlay text found on this image — you can add rows manually if needed.')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not detect text')
    }
  }

  const runTranslateImage = async () => {
    if (!sourceImageUrl) return
    try {
      const cleanSegments = segments.filter((s) => s.original.trim() && s.translated.trim())
      const res = await translateMut.mutateAsync({
        imageUrl: sourceImageUrl,
        targetLanguage: targetLang,
        segments: cleanSegments,
        ...(translateNotes.trim() && { instructions: translateNotes.trim() }),
        productId,
      })
      await afterGenerated(res.url)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Image translation failed')
    }
  }

  const runBanner = async () => {
    if (!bannerPrompt.trim()) {
      toast.error('Describe the banner theme or visual style first')
      return
    }
    try {
      const res = await bannerMut.mutateAsync({
        themePrompt: bannerPrompt.trim(),
        aspectRatio: bannerRatio,
        mode: bannerMode,
        ...(headline.trim() && { headline: headline.trim() }),
        ...(subheadline.trim() && { subheadline: subheadline.trim() }),
        ...(useSourceAsRef && sourceImageUrl && { referenceImageUrls: [sourceImageUrl] }),
        productId,
      })
      await afterGenerated(res.url)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Banner generation failed')
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !isBusy && setOpen(next)}>
      <DialogTrigger
        render={
          (trigger as React.ReactElement) ?? (
            <Button type="button" variant="outline" size="sm">
              <SparklesIcon />
              AI Visual Studio
            </Button>
          )
        }
      />
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>AI Visual &amp; Media Studio</DialogTitle>
          <DialogDescription>
            Retouch product photos, translate in-image text overlays, or generate promotional banners. Originals are
            always preserved in your media library.
          </DialogDescription>
        </DialogHeader>

        {!visualReady ? (
          <div className="space-y-3 rounded-lg border bg-muted/30 p-4 text-sm">
            <p className="font-medium">Enable a visual generation engine first</p>
            <p className="text-muted-foreground">
              Photo retouching, in-image translation and banner generation require{' '}
              <strong>Google Gemini (Nano Banana)</strong> or <strong>OpenAI Image</strong> under Settings → AI.
            </p>
            <Button
              type="button"
              size="sm"
              nativeButton={false}
              render={<Link to="/admin/settings" />}
              onClick={() => setOpen(false)}
            >
              Open Settings → AI
            </Button>
          </div>
        ) : (
          <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1">
            {/* Tab selector */}
            <div className="flex flex-wrap gap-1.5 border-b pb-2.5">
              {sourceImageUrl && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant={tab === 'retouch' ? 'default' : 'ghost'}
                    onClick={() => {
                      setTab('retouch')
                      setGeneratedUrl(null)
                    }}
                  >
                    <Wand2Icon />
                    Photo Retouch &amp; Scene
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={tab === 'translate' ? 'default' : 'ghost'}
                    onClick={() => {
                      setTab('translate')
                      setGeneratedUrl(null)
                    }}
                  >
                    <LanguagesIcon />
                    Image Translation
                  </Button>
                </>
              )}
              <Button
                type="button"
                size="sm"
                variant={tab === 'banner' ? 'default' : 'ghost'}
                onClick={() => {
                  setTab('banner')
                  setGeneratedUrl(null)
                }}
              >
                <SparklesIcon />
                Marketing Banner
              </Button>
            </div>

            {/* Side-by-side preview when a result exists */}
            {generatedUrl ? (
              <div className="space-y-3">
                <div className={`grid gap-3 ${sourceImageUrl ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
                  {sourceImageUrl && (
                    <div className="space-y-1">
                      <div className="text-xs text-muted-foreground">Original</div>
                      <img
                        src={sourceImageUrl}
                        alt="Original"
                        referrerPolicy="no-referrer"
                        className="max-h-64 w-full rounded-lg border bg-muted/20 object-contain"
                      />
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-primary">✨ AI Generated (saved to files)</div>
                    <img
                      src={generatedUrl}
                      alt="AI Result"
                      referrerPolicy="no-referrer"
                      className="max-h-64 w-full rounded-lg border border-primary/50 bg-muted/20 object-contain"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <>
                {tab === 'retouch' && sourceImageUrl && (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
                    <img
                      src={sourceImageUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="size-32 rounded-lg border object-cover"
                    />
                    <FieldGroup>
                      <Field>
                        <FieldLabel>Retouch mode</FieldLabel>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(
                            [
                              ['white_bg', 'Pure White BG'],
                              ['scene', 'Lifestyle Scene'],
                              ['enhance', 'Enhance & Clean'],
                              ['expand', 'Expand / Outpaint'],
                            ] as const
                          ).map(([id, label]) => (
                            <Button
                              key={id}
                              type="button"
                              size="sm"
                              variant={retouchMode === id ? 'secondary' : 'outline'}
                              onClick={() => setRetouchMode(id)}
                              className="justify-start"
                            >
                              {label}
                            </Button>
                          ))}
                        </div>
                      </Field>

                      {retouchMode === 'scene' && (
                        <Field>
                          <FieldLabel>Target lifestyle scene</FieldLabel>
                          <Input
                            value={scenePreset}
                            onChange={(e) => setScenePreset(e.target.value)}
                            placeholder="Describe the background setting…"
                          />
                          <div className="flex flex-wrap gap-1 pt-1">
                            {SCENE_PRESETS.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => setScenePreset(preset)}
                                className="rounded border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                              >
                                {preset}
                              </button>
                            ))}
                          </div>
                        </Field>
                      )}

                      {retouchMode === 'expand' && (
                        <Field>
                          <FieldLabel>Target aspect ratio</FieldLabel>
                          <Select value={retouchRatio} onValueChange={(v) => setRetouchRatio(v as AspectRatio)}>
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="16:9">16:9 Widescreen Banner</SelectItem>
                              <SelectItem value="4:5">4:5 Mobile Portrait</SelectItem>
                              <SelectItem value="1:1">1:1 Square</SelectItem>
                              <SelectItem value="21:9">21:9 Ultra-wide</SelectItem>
                            </SelectContent>
                          </Select>
                        </Field>
                      )}

                      <Field>
                        <FieldLabel>Extra instructions (optional)</FieldLabel>
                        <Input
                          value={retouchNotes}
                          onChange={(e) => setRetouchNotes(e.target.value)}
                          placeholder="e.g. Remove watermark in bottom-right corner, warm golden-hour light"
                        />
                      </Field>
                    </FieldGroup>
                  </div>
                )}

                {tab === 'translate' && sourceImageUrl && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="min-w-44 flex-1">
                        <FieldLabel className="mb-1.5 block">Target language</FieldLabel>
                        <Select value={targetLang} onValueChange={(v) => v && setTargetLang(v)}>
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {TARGET_LANGUAGES.map((lang) => (
                              <SelectItem key={lang} value={lang}>
                                {lang}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void runDetectText()}
                        disabled={isBusy}
                      >
                        {detectTextMut.isPending ? 'Scanning text…' : '1. Detect & translate text'}
                      </Button>
                    </div>

                    <div className="space-y-2 rounded-lg border p-3">
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Review or edit text replacements before redrawing the image</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setSegments((s) => [...s, { original: '', translated: '' }])}
                        >
                          <PlusIcon className="size-3" /> Add row
                        </Button>
                      </div>
                      {segments.length === 0 ? (
                        <p className="py-3 text-center text-xs text-muted-foreground">
                          Click “1. Detect &amp; translate text” to extract callouts, or translate directly below.
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {segments.map((seg, idx) => (
                            <div key={idx} className="grid grid-cols-[1fr_1fr_auto] items-center gap-1.5">
                              <Input
                                value={seg.original}
                                placeholder="Original text on image"
                                onChange={(e) =>
                                  setSegments((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, original: e.target.value } : item)),
                                  )
                                }
                              />
                              <Input
                                value={seg.translated}
                                placeholder="Translated text"
                                onChange={(e) =>
                                  setSegments((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, translated: e.target.value } : item)),
                                  )
                                }
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-8"
                                onClick={() => setSegments((prev) => prev.filter((_, i) => i !== idx))}
                              >
                                <Trash2Icon className="size-3.5" />
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <Field>
                      <FieldLabel>Typesetting notes (optional)</FieldLabel>
                      <Input
                        value={translateNotes}
                        onChange={(e) => setTranslateNotes(e.target.value)}
                        placeholder="e.g. Keep bold sans-serif white font"
                      />
                    </Field>
                  </div>
                )}

                {tab === 'banner' && (
                  <FieldGroup>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field>
                        <FieldLabel>Banner size / placement</FieldLabel>
                        <Select value={bannerRatio} onValueChange={(v) => setBannerRatio(v as AspectRatio)}>
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="16:9">16:9 Desktop Hero Banner</SelectItem>
                            <SelectItem value="4:5">4:5 Mobile Campaign Poster</SelectItem>
                            <SelectItem value="21:9">21:9 Collection Header Strip</SelectItem>
                            <SelectItem value="1:1">1:1 Social / Grid Promo</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>

                      <Field>
                        <FieldLabel>Typography mode</FieldLabel>
                        <Select value={bannerMode} onValueChange={(v) => setBannerMode(v as BannerMode)}>
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="clean_backdrop">Clean Backdrop (Best for Theme Hero HTML)</SelectItem>
                            <SelectItem value="poster_with_text">Poster with Embedded Headline</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                    </div>

                    <Field>
                      <FieldLabel>Visual theme &amp; scene description</FieldLabel>
                      <Input
                        value={bannerPrompt}
                        onChange={(e) => setBannerPrompt(e.target.value)}
                        placeholder="e.g. Moody alpine winter storm landscape, dramatic rim lighting, space on left for hero text"
                      />
                    </Field>

                    {bannerMode === 'poster_with_text' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field>
                          <FieldLabel>Poster headline</FieldLabel>
                          <Input
                            value={headline}
                            onChange={(e) => setHeadline(e.target.value)}
                            placeholder="e.g. WINTER OUTDOOR SALE"
                          />
                        </Field>
                        <Field>
                          <FieldLabel>Subheadline</FieldLabel>
                          <Input
                            value={subheadline}
                            onChange={(e) => setSubheadline(e.target.value)}
                            placeholder="e.g. Up to 30% Off All Waterproof Gear"
                          />
                        </Field>
                      </div>
                    )}

                    {sourceImageUrl && (
                      <label className="flex cursor-pointer items-center gap-2 rounded-lg border p-2.5 text-xs">
                        <input
                          type="checkbox"
                          checked={useSourceAsRef}
                          onChange={(e) => setUseSourceAsRef(e.target.checked)}
                        />
                        <img
                          src={sourceImageUrl}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="size-8 rounded border object-cover"
                        />
                        <span>Feature this product photo as the centerpiece of the banner</span>
                      </label>
                    )}
                  </FieldGroup>
                )}
              </>
            )}
          </div>
        )}

        {visualReady && (
          <DialogFooter>
            {generatedUrl ? (
              <>
                <Button type="button" variant="ghost" onClick={() => setGeneratedUrl(null)}>
                  Try again
                </Button>
                {onReplace && sourceImageUrl && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={async () => {
                      await onReplace(generatedUrl)
                      setOpen(false)
                    }}
                  >
                    Replace original image
                  </Button>
                )}
                <Button
                  type="button"
                  onClick={async () => {
                    await onInsert(generatedUrl)
                    setOpen(false)
                  }}
                >
                  {sourceImageUrl ? 'Add as new image' : 'Use generated image'}
                </Button>
              </>
            ) : (
              <>
                {tab === 'retouch' && (
                  <Button type="button" onClick={() => void runRetouch()} disabled={isBusy}>
                    <SparklesIcon />
                    {retouchMut.isPending ? 'Generating image…' : 'Run AI Retouch'}
                  </Button>
                )}
                {tab === 'translate' && (
                  <Button type="button" onClick={() => void runTranslateImage()} disabled={isBusy}>
                    <LanguagesIcon />
                    {translateMut.isPending ? 'Redrawing translated image…' : '2. Erase & redraw translated image'}
                  </Button>
                )}
                {tab === 'banner' && (
                  <Button type="button" onClick={() => void runBanner()} disabled={isBusy}>
                    <SparklesIcon />
                    {bannerMut.isPending ? 'Generating banner…' : 'Generate Banner'}
                  </Button>
                )}
              </>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
