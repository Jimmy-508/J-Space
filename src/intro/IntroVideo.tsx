import { useCallback, useEffect, useRef, useState } from 'react'

const SEEN_KEY = 'jspace-intro-seen'

const LANDSCAPE_POOL = [
  'intro/virgo-wide-sailormoon.mp4',
  'intro/virgo-wide-standard.mp4',
  'intro/ad-wide-35.mp4',
  'intro/ad-wide-30.mp4',
]

const PORTRAIT_POOL = ['intro/virgo-portrait.mp4', 'intro/ad-portrait.mp4']

type NetworkInformationLike = {
  saveData?: boolean
  effectiveType?: string
}

function isSlowNetwork(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformationLike }).connection
  if (!connection) return false
  if (connection.saveData) return true
  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g'
}

function pickIntroSrc(): string | null {
  try {
    if (sessionStorage.getItem(SEEN_KEY)) return null
  } catch {
    // sessionStorage unavailable (private mode etc.) — fall through and play.
  }
  if (isSlowNetwork()) return null
  const pool = window.innerWidth >= window.innerHeight ? LANDSCAPE_POOL : PORTRAIT_POOL
  const file = pool[Math.floor(Math.random() * pool.length)]
  return `${import.meta.env.BASE_URL}${file}`
}

function markSeen() {
  try {
    sessionStorage.setItem(SEEN_KEY, '1')
  } catch {
    // Ignore — worst case the intro replays on the next full load.
  }
}

export default function IntroVideo() {
  const [src] = useState<string | null>(pickIntroSrc)
  const [leaving, setLeaving] = useState(false)
  const [gone, setGone] = useState(false)
  const [muted, setMuted] = useState(true)
  const videoRef = useRef<HTMLVideoElement>(null)
  const finishingRef = useRef(false)
  const stallTimerRef = useRef<number | null>(null)

  const finish = useCallback(() => {
    if (finishingRef.current) return
    finishingRef.current = true
    markSeen()
    setLeaving(true)
    window.setTimeout(() => setGone(true), 650)
  }, [])

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = muted
    }
  }, [muted, src])

  // Mark seen as soon as the intro starts, so a mid-intro refresh does not
  // replay it (spec: once per session, refresh included). Also bail into the
  // site instead of sitting on a black overlay when autoplay is blocked
  // (e.g. iOS Low Power Mode) or the stream never gets going on slow Wi-Fi
  // that the slow-network check cannot see (iOS has no navigator.connection).
  useEffect(() => {
    if (!src) return
    markSeen()
    const video = videoRef.current
    if (!video) return
    video.play().catch(() => finish())
    const startTimer = window.setTimeout(() => {
      if (video.currentTime < 0.1) finish()
    }, 8000)
    return () => {
      window.clearTimeout(startTimer)
      if (stallTimerRef.current !== null) window.clearTimeout(stallTimerRef.current)
    }
  }, [src, finish])

  const handleWaiting = useCallback(() => {
    if (stallTimerRef.current !== null) window.clearTimeout(stallTimerRef.current)
    stallTimerRef.current = window.setTimeout(finish, 12000)
  }, [finish])

  const handlePlaying = useCallback(() => {
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current)
      stallTimerRef.current = null
    }
  }, [])

  if (!src || gone) return null

  const toggleSound = () => {
    setMuted((current) => !current)
  }

  return (
    <div className={`intro-overlay${leaving ? ' intro-overlay--leaving' : ''}`} aria-hidden={leaving}>
      <video
        ref={videoRef}
        className="intro-video"
        src={src}
        autoPlay
        muted
        playsInline
        preload="auto"
        onEnded={finish}
        onError={finish}
        onWaiting={handleWaiting}
        onPlaying={handlePlaying}
      />
      <button
        type="button"
        className="intro-btn intro-btn--sound"
        onClick={toggleSound}
        aria-label={muted ? '開啟聲音' : '關閉聲音'}
      >
        {muted ? (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M11 5 6.5 9H3v6h3.5L11 19V5z" fill="currentColor" stroke="none" />
            <line x1="16" y1="9.5" x2="21" y2="14.5" />
            <line x1="21" y1="9.5" x2="16" y2="14.5" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M11 5 6.5 9H3v6h3.5L11 19V5z" fill="currentColor" stroke="none" />
            <path d="M15.5 9.2a4 4 0 0 1 0 5.6" />
            <path d="M18.2 6.8a7.4 7.4 0 0 1 0 10.4" />
          </svg>
        )}
      </button>
      <button type="button" className="intro-btn intro-btn--skip" onClick={finish} aria-label="跳過開場影片">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 5.8v12.4L15.5 12z" fill="currentColor" stroke="none" />
          <line x1="18.5" y1="5.5" x2="18.5" y2="18.5" />
        </svg>
      </button>
    </div>
  )
}
