/**
 * Animated glossy capsule Scraping Button scaled to fit the sidebar (~40% larger than standard sidebar buttons).
 */
export default function ScrapingButton({
    onClick,
    disabled = false,
    loading = false,
    label = 'SCRAPING',
    ariaLabel = 'Start scraping',
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={ariaLabel}
            dir="ltr"
            className="
                group relative isolate
                flex items-center
                w-full
                h-[54px]
                rounded-full
                transition-transform duration-300
                hover:scale-[1.02]
                active:scale-[0.98]
                disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:scale-100 disabled:active:scale-100
                cursor-pointer
                outline-none
            "
        >
            {/* ===== ОВАЛЬНА ЧАСТИНА ===== */}

            {/* Зовнішня металева рамка */}
            <div
                className="
                    absolute
                    left-[23px]
                    right-0 top-[4px] bottom-[4px]
                    rounded-full
                    bg-gradient-to-b
                    from-[#b9f3ff]
                    via-[#078aff]
                    to-[#003c9c]
                    p-[2px]
                    shadow-[0_0_10px_rgba(0,140,255,0.55),0_4px_10px_rgba(0,0,0,0.3)]
                "
            >
                {/* Внутрішня темно-синя рамка */}
                <div
                    className="
                        relative h-full w-full
                        rounded-full
                        bg-gradient-to-b
                        from-[#004aab]
                        via-[#0875d9]
                        to-[#002c75]
                        p-[2px]
                    "
                >
                    {/* Червона поверхня */}
                    <div
                        className="
                            relative h-full w-full
                            rounded-full overflow-hidden
                            bg-gradient-to-b
                            from-[#ff263c]
                            via-[#ff001e]
                            to-[#e90027]
                            border border-[#ff7585]
                        "
                    >
                        {/* Внутрішній білий пунктир */}
                        <div
                            className="
                                absolute inset-[3px]
                                rounded-full
                                border-[1.5px] border-dashed
                                border-white/90
                                pointer-events-none
                            "
                        />

                        {/* Відблиск поверхні */}
                        <div
                            className="
                                absolute inset-x-[15%] top-0
                                h-[1.5px] rounded-full
                                bg-white/50 blur-[1px]
                            "
                        />
                    </div>
                </div>
            </div>

            {/* ===== КРУГЛА КНОПКА PLAY ===== */}

            {/* Зовнішня металева окантовка */}
            <div
                className="
                    absolute left-0 top-1/2
                    -translate-y-1/2
                    w-[54px] h-[54px]
                    rounded-full
                    bg-gradient-to-br
                    from-[#d5faff]
                    via-[#159dff]
                    to-[#003a99]
                    p-[2px]
                    shadow-[0_0_12px_rgba(0,140,255,0.6),0_4px_10px_rgba(0,0,0,0.35)]
                    transition-all duration-300
                    group-hover:shadow-[0_0_18px_rgba(0,160,255,0.9)]
                    group-hover:scale-[1.03]
                    group-disabled:group-hover:scale-100
                "
            >
                {/* Темно-синє внутрішнє кільце */}
                <div
                    className="
                        w-full h-full rounded-full
                        bg-gradient-to-b
                        from-[#003d91]
                        to-[#001e65]
                        p-[2px]
                    "
                >
                    {/* Червоний круг */}
                    <div
                        className="
                            relative w-full h-full
                            rounded-full
                            border border-[#ff6578]
                            bg-gradient-to-br
                            from-[#ff263b]
                            via-[#ff001e]
                            to-[#df0027]
                            flex items-center justify-center
                            shadow-inner
                        "
                    >
                        {/* Відблиск */}
                        <div
                            className="
                                absolute top-[3px] left-[18%]
                                w-[65%] h-[4px]
                                rounded-full
                                bg-white/30 blur-[2px]
                            "
                        />

                        {/* Трикутник Play або індикатор сканування */}
                        {loading ? (
                            <div
                                className="relative z-10 w-[20px] h-[20px] border-[3px] border-[#ffffff] border-t-transparent rounded-full animate-spin"
                                aria-hidden="true"
                            />
                        ) : (
                            <svg
                                viewBox="0 0 100 100"
                                className="
                                    relative z-10
                                    w-[23px] h-[23px]
                                    drop-shadow-[0_2px_2px_rgba(0,0,0,0.2)]
                                "
                                aria-hidden="true"
                            >
                                <path
                                    d="M25 12 Q20 8 20 20 L20 80 Q20 92 31 85 L83 55 Q94 49 83 43 Z"
                                    fill="white"
                                />
                            </svg>
                        )}
                    </div>
                </div>
            </div>

            {/* ===== НАПИС SCRAPING ===== */}

            <span
                className={`
                    absolute
                    left-[58px]
                    right-[10px]
                    text-center
                    ${loading ? 'text-[14px]' : 'text-[17px]'}
                    font-extrabold
                    tracking-wide
                    text-[#ffffff]
                    whitespace-nowrap
                    truncate
                    leading-none
                    select-none
                    [text-shadow:none]
                    [-webkit-text-stroke:0]
                `}
            >
                {label}
            </span>
        </button>
    );
}
