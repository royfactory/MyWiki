// 06 §0.3 회사 심볼 자리. 원본 SVG가 아직 없어(08 T3) 코드로 그린 **임시 심볼**을 쓴다:
// 둥근 사각 안에 펼친 책 + 오른쪽 아래 "책 귀퉁이" 접힘. 색은 currentColor(놓이는 곳의 토큰 색)
export function BrandSymbol({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden
      focusable="false"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 4.5h9.5a3 3 0 0 1 3 3V19.5H8a3 3 0 0 1-3-3z" />
      <path d="M8.5 9h5.5M8.5 12.5h5.5" />
      <path d="M17.5 15.5 21 19.5h-3.5z" fill="currentColor" />
    </svg>
  );
}

/** 06 §0.3 로그인 화면 워드마크: 심볼 + "SAE-A Libro" (Pretendard 700, CI 블루 · 다크에서는 흰색), 높이 32px */
export function Wordmark({ label }: { label: string }) {
  return (
    <div
      className="flex h-8 items-center justify-center gap-2 text-wordmark"
      role="img"
      aria-label={label}
    >
      <BrandSymbol size={32} />
      <span aria-hidden className="text-ui-wordmark leading-none font-bold tracking-[-0.02em]">
        SAE-A <span className="font-bold">Libro</span>
      </span>
    </div>
  );
}
