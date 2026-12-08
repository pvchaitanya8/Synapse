import { useEffect, useState } from 'react'
import { useAuthStore } from '../store/authStore'

interface UnlockAnimationProps {
  onComplete: () => void
}

export default function UnlockAnimation({ onComplete }: UnlockAnimationProps) {
  const user = useAuthStore((state) => state.user)
  const [showStrip, setShowStrip] = useState(false)
  const [visibleDays, setVisibleDays] = useState<number>(0)
  const [now] = useState(new Date())

  // Generate days for the current week (Monday-Sunday)
  const weekDays = []
  const todayDate = now.getDate()
  // getDay() returns 0 for Sunday, 1 for Monday. We want Monday=0, Sunday=6
  const currentDayOfWeek = now.getDay() === 0 ? 6 : now.getDay() - 1

  const monday = new Date(now)
  monday.setDate(now.getDate() - currentDayOfWeek)

  for (let i = 0; i < 7; i++) {
    const d = new Date(monday)
    d.setDate(monday.getDate() + i)
    weekDays.push({
      date: d.getDate(),
      name: d.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase(),
      isToday: d.getDate() === todayDate && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear(),
    })
  }

  useEffect(() => {
    // 1. After 300ms: slide up day strip
    const stripTimer = setTimeout(() => {
      setShowStrip(true)
    }, 300)

    // 2. After 600ms (300ms + 300ms): start fading in tiles
    const tileTimers: ReturnType<typeof setTimeout>[] = []
    for (let i = 0; i < 7; i++) {
      tileTimers.push(
        setTimeout(() => {
          setVisibleDays((prev) => Math.max(prev, i + 1))
        }, 600 + i * 50)
      )
    }

    // 3. After total 1500ms: complete
    const completeTimer = setTimeout(() => {
      onComplete()
    }, 1500)

    return () => {
      clearTimeout(stripTimer)
      clearTimeout(completeTimer)
      tileTimers.forEach(clearTimeout)
    }
  }, [onComplete])

  // Clock generation (static)
  const currentHours = now.getHours() % 12
  const currentMinutes = now.getMinutes()
  const currentSeconds = now.getSeconds()

  const hourAngle = (currentHours + currentMinutes / 60) * 30
  const minuteAngle = (currentMinutes + currentSeconds / 60) * 6
  const secondAngle = currentSeconds * 6

  const tickMarks = Array.from({ length: 60 }).map((_, i) => {
    const isMultipleOf15 = i % 15 === 0
    const isMultipleOf5 = i % 5 === 0

    return (
      <div
        key={i}
        className="absolute bottom-1/2 left-1/2 origin-bottom"
        style={{
          transform: `translateX(-50%) rotate(${i * 6}deg)`,
          height: '110px', // radius of 220px clock
        }}
      >
        <div
          style={{
            height: isMultipleOf15 ? '14px' : isMultipleOf5 ? '10px' : '6px',
            width: isMultipleOf15 ? '3px' : isMultipleOf5 ? '2px' : '1px',
            backgroundColor: isMultipleOf15
              ? 'var(--text-primary)'
              : isMultipleOf5
              ? 'var(--text-secondary)'
              : 'var(--text-muted)',
            opacity: !isMultipleOf15 && !isMultipleOf5 ? 0.5 : 1,
            margin: '0 auto',
            borderRadius: '2px',
          }}
        />
      </div>
    )
  })

  return (
    <div className="fixed inset-0 z-[100] bg-[var(--bg-base)]">
      {/* Orbital Arcs SVG */}
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full z-0"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0 }}
      >
        <style>
          {`
            @keyframes rotateArcClockwise { to { transform: rotate(360deg); } }
            @keyframes rotateArcCounter { to { transform: rotate(-360deg); } }
          `}
        </style>
        <g style={{ transformOrigin: '50% 55%', animation: 'rotateArcClockwise 20s linear infinite' }}>
          <ellipse
            cx="50%"
            cy="55%"
            rx="45%"
            ry="65%"
            stroke="var(--accent-blue-bright)"
            strokeWidth={3}
            fill="none"
            strokeDasharray="70% 30%"
            filter="blur(1px)"
          />
        </g>
        <g style={{ transformOrigin: '50% 55%', animation: 'rotateArcCounter 20s linear infinite' }}>
          <ellipse
            cx="50%"
            cy="55%"
            rx="65%"
            ry="45%"
            stroke="var(--accent-blue-bright)"
            strokeWidth={3}
            fill="none"
            strokeDasharray="70% 30%"
            filter="blur(1px)"
          />
        </g>
      </svg>

      {/* Main Center Content */}
      <div className="relative z-10 flex h-full flex-col items-center justify-center pt-8">
        {/* Loading Label */}
        <div
          className="mb-[20px]"
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--text-sm)',
            color: 'var(--text-primary)',
            letterSpacing: '2px',
          }}
        >
          LOADING WORKSPACE
        </div>

        {/* Analog Clock */}
        <div
          className="relative"
          style={{
            width: '220px',
            height: '220px',
            borderRadius: '50%',
            background: 'var(--bg-surface-1)',
            border: '1px solid var(--border-panel)',
            boxShadow: 'var(--glow-panel)',
          }}
        >
          {tickMarks}

          {/* Hour Hand */}
          <div
            className="absolute bottom-1/2 left-1/2 origin-bottom rounded-full"
            style={{
              width: '3px',
              height: '60px',
              backgroundColor: 'var(--text-primary)',
              transform: `translateX(-50%) rotate(${hourAngle}deg)`,
              zIndex: 2,
            }}
          />

          {/* Minute Hand */}
          <div
            className="absolute bottom-1/2 left-1/2 origin-bottom rounded-full"
            style={{
              width: '2px',
              height: '80px',
              backgroundColor: 'var(--text-primary)',
              transform: `translateX(-50%) rotate(${minuteAngle}deg)`,
              zIndex: 3,
            }}
          />

          {/* Second Hand */}
          <div
            className="absolute bottom-1/2 left-1/2 origin-bottom rounded-full"
            style={{
              width: '1px',
              height: '85px',
              backgroundColor: 'var(--color-danger)',
              transform: `translateX(-50%) rotate(${secondAngle}deg)`,
              zIndex: 4,
            }}
          />

          {/* Center Dot */}
          <div
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{
              width: '8px',
              height: '8px',
              backgroundColor: 'var(--accent-blue-bright)',
              zIndex: 5,
            }}
          />

          {/* Avatar Area */}
          <div
            className="absolute bottom-0 left-1/2 -translate-x-1/2 overflow-hidden flex items-end justify-center pb-4"
            style={{ width: '80%', height: '60%', zIndex: 1 }}
          >
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-2xl font-bold text-[var(--text-on-accent)] shadow-[var(--glow-blue)]">
              {(user?.name || 'U').charAt(0).toUpperCase()}
            </div>
          </div>
        </div>

        {/* Spacer to replace PIN pill & Forgot link layout */}
        <div style={{ marginTop: '32px', height: '100px' }}></div>
      </div>

      {/* Bottom Day Strip */}
      <div
        className="fixed bottom-0 left-0 right-0 z-20 flex flex-col items-center justify-start border-t border-[var(--border-panel)] bg-[var(--bg-surface-2)] transition-transform duration-500 ease-out"
        style={{
          height: '80px',
          transform: showStrip ? 'translateY(0)' : 'translateY(80px)',
        }}
      >
        <div className="absolute -top-3 left-1/2 -translate-x-1/2 text-[10px] text-[var(--text-muted)]">
          ^
        </div>
        <div className="flex h-full items-center justify-center gap-2 px-4">
          {weekDays.map((day, i) => (
            <div
              key={i}
              className={`flex flex-col items-center justify-center transition-opacity duration-300 ${
                day.isToday ? 'bg-[var(--bg-surface-3)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-muted)]'
              }`}
              style={{
                width: '64px',
                height: '56px',
                borderRadius: 'var(--radius-md)',
                opacity: i < visibleDays ? 1 : 0,
              }}
            >
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                }}
              >
                {day.name}
              </span>
              <span
                style={{
                  fontSize: 'var(--text-md)',
                  fontWeight: day.isToday ? 700 : 500,
                  marginTop: '2px',
                }}
              >
                {day.date}
              </span>
              {day.isToday && (
                <div
                  className="mt-1 rounded-full bg-[var(--accent-blue-bright)]"
                  style={{ width: '4px', height: '4px' }}
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
