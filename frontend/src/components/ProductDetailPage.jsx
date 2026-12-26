import { useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import { useTranslation } from '../locales/LanguageContext';
import LanguageSelector from './LanguageSelector';
import ThemeSelector from './ThemeSelector';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5050';

function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function ProductDetailPage() {
    const { t } = useTranslation();

    const params = useMemo(() => {
        const sp = new URLSearchParams(window.location.search);
        const source = sp.get('source');
        const customPath = sp.get('customPath');
        return {
            tableName: sp.get('table') || '',
            cardId: sp.get('id') || '',
            dbSettings:
                source === 'custom' && customPath
                    ? { source: 'custom', customPath }
                    : { source: 'default' },
        };
    }, []);

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [payload, setPayload] = useState(null);
    const [activeImageIdx, setActiveImageIdx] = useState(0);
    const [lightboxOpen, setLightboxOpen] = useState(false);
    const [descMode, setDescMode] = useState('text');

    useEffect(() => {
        if (!params.tableName || !params.cardId) {
            return;
        }

        let cancelled = false;
        axios
            .post(`${backendUrl}/api/products/detail`, {
                tableName: params.tableName,
                cardId: params.cardId,
                dbSettings: params.dbSettings,
            })
            .then((res) => {
                if (cancelled) return;
                if (res.data?.success) {
                    setPayload(res.data);
                    if (!res.data.product?.descriptionText && res.data.product?.descriptionHtml) {
                        setDescMode('html');
                    }
                    const title = res.data.product?.title || params.cardId;
                    document.title = `${title} — ${t('productDetail.title')}`;
                } else {
                    setError(res.data?.error || 'Unknown error');
                }
            })
            .catch((err) => {
                if (cancelled) return;
                setError(err.response?.data?.error || err.message);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [params, t]);

    const mediaFiles = useMemo(() => payload?.mediaFiles || [], [payload]);
    const localImages = useMemo(
        () =>
            mediaFiles
                .filter((m) => m.kind === 'image')
                .map((m) => ({
                    src: `${backendUrl}${m.url}`,
                    label: m.name,
                    size: m.size,
                    isLocal: true,
                })),
        [mediaFiles],
    );
    const localVideos = useMemo(
        () => mediaFiles.filter((m) => m.kind === 'video'),
        [mediaFiles],
    );
    const localDocuments = useMemo(
        () =>
            mediaFiles.filter((m) => m.kind === 'document' || m.kind === 'other'),
        [mediaFiles],
    );

    const remoteImages = useMemo(() => {
        const list = payload?.product?.images || [];
        const seen = new Set();
        const result = [];
        for (const u of list) {
            if (
                typeof u === 'string' &&
                u.startsWith('http') &&
                !seen.has(u)
            ) {
                seen.add(u);
                result.push({ src: u, label: u, isLocal: false });
            }
        }
        return result;
    }, [payload]);

    const gallery = localImages.length > 0 ? localImages : remoteImages;

    const handlePrev = useCallback(() => {
        if (gallery.length === 0) return;
        setActiveImageIdx((prev) => (prev - 1 + gallery.length) % gallery.length);
    }, [gallery.length]);

    const handleNext = useCallback(() => {
        if (gallery.length === 0) return;
        setActiveImageIdx((prev) => (prev + 1) % gallery.length);
    }, [gallery.length]);

    useEffect(() => {
        if (!lightboxOpen) return;
        const onKey = (e) => {
            if (e.key === 'Escape') setLightboxOpen(false);
            if (e.key === 'ArrowLeft') handlePrev();
            if (e.key === 'ArrowRight') handleNext();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [lightboxOpen, handlePrev, handleNext]);

    const product = payload?.product || null;
    const card = payload?.card || null;
    const specificsEntries = useMemo(() => {
        const obj = product?.itemSpecifics;
        if (!obj || typeof obj !== 'object') return [];
        return Object.entries(obj).filter(
            ([, v]) => v !== undefined && v !== null && String(v).trim() !== '',
        );
    }, [product]);

    const sanitizedDescriptionHtml = useMemo(() => {
        const raw = product?.descriptionHtml || '';
        if (!raw) return '';
        // Strip script tags for clean sandboxed display
        return raw.replace(/<script[\s\S]*?<\/script>/gi, '');
    }, [product]);

    const hasParams = Boolean(params.tableName && params.cardId);

    return (
        <div className="min-h-screen bg-slate-950 text-slate-100 p-4 sm:p-8 font-sans selection:bg-cyan-500 selection:text-slate-900">
            <div className="max-w-6xl mx-auto space-y-6">
                {/* HEADER */}
                <header className="bg-slate-900/40 backdrop-blur-md border border-slate-800/80 px-6 py-4 rounded-3xl shadow-2xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div className="min-w-0">
                        <p className="text-[11px] font-mono text-cyan-400 uppercase tracking-wider">
                            {t('productDetail.title')}
                        </p>
                        <h1 className="text-lg sm:text-2xl font-bold text-slate-100 truncate">
                            {product?.title || params.cardId}
                        </h1>
                        {params.tableName && (
                            <p className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                                {payload?.goodsTableName || `${params.tableName}_goods`}
                            </p>
                        )}
                    </div>

                    <div className="self-end sm:self-auto flex items-center gap-2 shrink-0">
                        <ThemeSelector />
                        <LanguageSelector />
                    </div>
                </header>

                {/* MISSING PARAMS */}
                {!hasParams && (
                    <div className="rounded-3xl border border-rose-500/30 bg-rose-950/30 p-8 text-center text-sm text-rose-300 font-mono">
                        {t('productDetail.invalidParams')}
                    </div>
                )}

                {/* LOADING */}
                {hasParams && loading && (
                    <div className="rounded-3xl border border-slate-800 bg-slate-900/30 p-16 text-center text-slate-400 font-mono text-sm">
                        ⏳ {t('productDetail.loading')}
                    </div>
                )}

                {/* ERROR */}
                {hasParams && !loading && error && (
                    <div className="rounded-3xl border border-rose-500/30 bg-rose-950/30 p-8 space-y-2 text-center">
                        <h2 className="text-base font-bold text-rose-300">
                            {t('productDetail.errorTitle')}
                        </h2>
                        <p className="text-xs font-mono text-rose-400">{error}</p>
                    </div>
                )}

                {/* NOT FOUND IN _goods */}
                {hasParams && !loading && !error && payload && !product && (
                    <div className="rounded-3xl border border-amber-500/30 bg-amber-950/20 p-8 space-y-4">
                        <h2 className="text-lg font-bold text-amber-300">
                            {t('productDetail.notFoundTitle')}
                        </h2>
                        <p className="text-sm text-slate-300">
                            {t('productDetail.notFoundText', {
                                goodsTable:
                                    payload.goodsTableName ||
                                    `${params.tableName}_goods`,
                            })}
                        </p>
                        <p className="text-xs font-mono text-slate-400">
                            {t('productDetail.notScrapedText')}
                        </p>
                        {card && (
                            <div className="flex flex-wrap items-center gap-4 pt-3 border-t border-slate-800">
                                {card.img && (
                                    <img
                                        src={card.img}
                                        alt=""
                                        className="w-24 h-24 object-contain rounded-xl bg-slate-950 border border-slate-800 p-1"
                                    />
                                )}
                                <div className="space-y-2 text-xs font-mono">
                                    <div className="text-slate-400">
                                        {t('productDetail.cardId')}:{' '}
                                        <span className="text-slate-200">{card.id}</span>
                                    </div>
                                    {card.url && (
                                        <a
                                            href={card.url}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="inline-flex items-center gap-1.5 text-cyan-400 underline hover:text-cyan-300"
                                        >
                                            🔗 {t('productDetail.openOriginal')}
                                        </a>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* FULL PRODUCT DETAIL */}
                {hasParams && !loading && !error && product && (
                    <>
                        {/* BREADCRUMBS */}
                        {Array.isArray(product.breadcrumbs) &&
                            product.breadcrumbs.length > 0 && (
                                <nav className="text-xs font-mono text-slate-400 flex flex-wrap items-center gap-1.5 px-2">
                                    {product.breadcrumbs.map((crumb, idx) => (
                                        <span key={`${crumb}-${idx}`} className="flex items-center gap-1.5">
                                            {idx > 0 && <span className="text-slate-600">/</span>}
                                            <span>{crumb}</span>
                                        </span>
                                    ))}
                                </nav>
                            )}

                        {/* TOP GRID: MEDIA + SUMMARY */}
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                            {/* GALLERY */}
                            <section className="lg:col-span-6 rounded-3xl border border-slate-800 bg-slate-900/40 p-5 space-y-4">
                                <div className="flex items-center justify-between gap-2">
                                    <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-400">
                                        {localImages.length > 0
                                            ? `${t('productDetail.localMedia')} (${localImages.length})`
                                            : `${t('productDetail.remoteGallery')} (${remoteImages.length})`}
                                    </h2>
                                </div>

                                {gallery.length > 0 ? (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => setLightboxOpen(true)}
                                            className="w-full h-80 sm:h-96 bg-slate-950/80 border border-slate-800 rounded-2xl overflow-hidden flex items-center justify-center p-3 cursor-zoom-in group"
                                        >
                                            <img
                                                src={gallery[activeImageIdx]?.src || gallery[0].src}
                                                alt={product.title || ''}
                                                className="max-w-full max-h-full object-contain transition-transform duration-200 group-hover:scale-105"
                                            />
                                        </button>

                                        {gallery.length > 1 && (
                                            <div className="flex gap-2 overflow-x-auto pb-1 custom-scrollbar">
                                                {gallery.map((img, idx) => (
                                                    <button
                                                        key={`${img.src}-${idx}`}
                                                        type="button"
                                                        onClick={() => setActiveImageIdx(idx)}
                                                        className={`shrink-0 w-16 h-16 rounded-xl overflow-hidden border bg-slate-950 p-1 cursor-pointer transition-all ${
                                                            idx === activeImageIdx
                                                                ? 'border-cyan-500 ring-2 ring-cyan-500/30'
                                                                : 'border-slate-800 opacity-70 hover:opacity-100'
                                                        }`}
                                                        title={img.label}
                                                    >
                                                        <img
                                                            src={img.src}
                                                            alt=""
                                                            className="w-full h-full object-contain"
                                                        />
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </>
                                ) : (
                                    <div className="h-64 rounded-2xl border border-dashed border-slate-800 flex items-center justify-center text-xs font-mono text-slate-500 text-center px-4">
                                        {t('productDetail.noLocalMedia')}
                                    </div>
                                )}
                            </section>

                            {/* KEY INFO */}
                            <section className="lg:col-span-6 rounded-3xl border border-slate-800 bg-slate-900/40 p-6 flex flex-col gap-4">
                                <div className="space-y-2">
                                    {product.price && (
                                        <div className="text-3xl font-extrabold text-emerald-400">
                                            {product.price}
                                        </div>
                                    )}
                                    {product.approxPrice && (
                                        <div className="text-xs font-mono text-slate-400">
                                            {t('productDetail.approxPrice')}: {product.approxPrice}
                                        </div>
                                    )}
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                                    {product.condition && (
                                        <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3">
                                            <div className="font-mono text-slate-500 mb-1">
                                                {t('productDetail.condition')}
                                            </div>
                                            <div className="font-semibold text-slate-200">
                                                {product.condition}
                                            </div>
                                        </div>
                                    )}
                                    {product.availability && (
                                        <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3">
                                            <div className="font-mono text-slate-500 mb-1">
                                                {t('productDetail.availability')}
                                            </div>
                                            <div className="font-semibold text-slate-200">
                                                {product.availability}
                                            </div>
                                        </div>
                                    )}
                                    {product.sellerName && (
                                        <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3 sm:col-span-2">
                                            <div className="font-mono text-slate-500 mb-1">
                                                {t('productDetail.seller')}
                                            </div>
                                            <div className="font-semibold text-slate-200">
                                                {product.sellerName}{' '}
                                                {product.sellerScore && (
                                                    <span className="text-slate-400 font-mono">
                                                        {product.sellerScore}
                                                    </span>
                                                )}{' '}
                                                {product.sellerPositivePercent && (
                                                    <span className="text-emerald-400 font-mono">
                                                        • {product.sellerPositivePercent}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                    {product.shipping && (
                                        <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3 sm:col-span-2">
                                            <div className="font-mono text-slate-500 mb-1">
                                                {t('productDetail.shipping')}
                                            </div>
                                            <div className="text-slate-200">{product.shipping}</div>
                                        </div>
                                    )}
                                    {product.returnsPolicy && (
                                        <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3 sm:col-span-2">
                                            <div className="font-mono text-slate-500 mb-1">
                                                {t('productDetail.returns')}
                                            </div>
                                            <div className="text-slate-200">
                                                {product.returnsPolicy}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div className="flex flex-wrap gap-2 mt-auto pt-2">
                                    {(product.url || card?.url) && (
                                        <a
                                            href={product.url || card?.url}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="bg-linear-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow transition-all"
                                        >
                                            🔗 {t('productDetail.openOriginal')}
                                        </a>
                                    )}
                                    {payload?.hasLocalHtml && payload?.localHtmlUrl && (
                                        <a
                                            href={`${backendUrl}${payload.localHtmlUrl}`}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="bg-slate-900 border border-slate-700 hover:border-cyan-500/60 text-slate-200 text-xs font-bold px-4 py-2.5 rounded-xl transition-colors"
                                        >
                                            📄 {t('productDetail.openSavedHtml')}
                                        </a>
                                    )}
                                </div>
                            </section>
                        </div>

                        {/* VIDEOS */}
                        {localVideos.length > 0 && (
                            <section className="rounded-3xl border border-slate-800 bg-slate-900/40 p-6 space-y-4">
                                <h2 className="text-sm font-bold text-slate-200">
                                    🎬 {t('productDetail.videos')} ({localVideos.length})
                                </h2>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    {localVideos.map((vid) => (
                                        <div
                                            key={vid.name}
                                            className="rounded-2xl border border-slate-800 bg-slate-950 p-3 space-y-2"
                                        >
                                            <video
                                                controls
                                                src={`${backendUrl}${vid.url}`}
                                                className="w-full rounded-xl max-h-80 bg-black"
                                            />
                                            <div className="text-[11px] font-mono text-slate-400 flex justify-between gap-2">
                                                <span className="truncate">{vid.name}</span>
                                                <span className="shrink-0">{formatBytes(vid.size)}</span>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </section>
                        )}

                        {/* DOCUMENTS & OTHER LOCAL FILES */}
                        {localDocuments.length > 0 && (
                            <section className="rounded-3xl border border-slate-800 bg-slate-900/40 p-6 space-y-3">
                                <h2 className="text-sm font-bold text-slate-200">
                                    📎 {t('productDetail.documents')} ({localDocuments.length})
                                </h2>
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                                    {localDocuments.map((doc) => (
                                        <a
                                            key={doc.name}
                                            href={`${backendUrl}${doc.url}`}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="rounded-xl border border-slate-800 bg-slate-950/70 hover:border-cyan-500/50 p-3 flex items-center justify-between gap-3 text-xs font-mono transition-colors"
                                        >
                                            <span className="truncate text-cyan-400 underline">
                                                {doc.name}
                                            </span>
                                            <span className="text-slate-500 shrink-0">
                                                {formatBytes(doc.size)}
                                            </span>
                                        </a>
                                    ))}
                                </div>
                            </section>
                        )}

                        {/* ITEM SPECIFICS */}
                        {specificsEntries.length > 0 && (
                            <section className="rounded-3xl border border-slate-800 bg-slate-900/40 p-6 space-y-4">
                                <h2 className="text-sm font-bold text-slate-200">
                                    {t('productDetail.itemSpecifics')}
                                </h2>
                                <div className="overflow-x-auto">
                                    <table className="w-full text-xs border-collapse">
                                        <tbody className="divide-y divide-slate-800/70">
                                            {specificsEntries.map(([k, v]) => (
                                                <tr key={k} className="hover:bg-slate-950/40">
                                                    <td className="py-2.5 pr-4 font-mono text-slate-400 align-top w-56">
                                                        {k}
                                                    </td>
                                                    <td className="py-2.5 text-slate-200 break-words">
                                                        {typeof v === 'object'
                                                            ? JSON.stringify(v)
                                                            : String(v)}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </section>
                        )}

                        {/* DESCRIPTION */}
                        <section className="rounded-3xl border border-slate-800 bg-slate-900/40 p-6 space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <h2 className="text-sm font-bold text-slate-200">
                                    {t('productDetail.description')}
                                </h2>
                                {product.descriptionHtml && product.descriptionText && (
                                    <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs font-mono">
                                        <button
                                            type="button"
                                            onClick={() => setDescMode('text')}
                                            className={`px-3 py-1 rounded-lg cursor-pointer transition-colors ${
                                                descMode === 'text'
                                                    ? 'bg-cyan-600 text-white'
                                                    : 'text-slate-400 hover:text-slate-200'
                                            }`}
                                        >
                                            {t('productDetail.textView')}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setDescMode('html')}
                                            className={`px-3 py-1 rounded-lg cursor-pointer transition-colors ${
                                                descMode === 'html'
                                                    ? 'bg-cyan-600 text-white'
                                                    : 'text-slate-400 hover:text-slate-200'
                                            }`}
                                        >
                                            {t('productDetail.htmlView')}
                                        </button>
                                    </div>
                                )}
                            </div>

                            {!product.descriptionText && !product.descriptionHtml ? (
                                <p className="text-xs font-mono text-slate-500">
                                    {t('productDetail.noDescription')}
                                </p>
                            ) : descMode === 'html' && sanitizedDescriptionHtml ? (
                                <iframe
                                    sandbox=""
                                    title={t('productDetail.description')}
                                    srcDoc={sanitizedDescriptionHtml}
                                    className="w-full h-[520px] rounded-2xl border border-slate-800 bg-white"
                                />
                            ) : (
                                <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-200 bg-slate-950/60 border border-slate-800 rounded-2xl p-4 max-h-[520px] overflow-y-auto custom-scrollbar">
                                    {product.descriptionText}
                                </pre>
                            )}
                        </section>

                        {/* METADATA */}
                        <section className="rounded-3xl border border-slate-800 bg-slate-900/30 p-5 text-xs font-mono text-slate-400 space-y-1.5">
                            <div className="font-bold text-slate-300 mb-2">
                                {t('productDetail.metadata')}
                            </div>
                            <div className="break-all">
                                {t('productDetail.goodsTable')}:{' '}
                                <span className="text-slate-200">
                                    {payload.goodsTableName}
                                </span>
                            </div>
                            <div className="break-all">
                                {t('productDetail.cardId')}:{' '}
                                <span className="text-slate-200">{product.card_id}</span>
                            </div>
                            {product.itemId && (
                                <div className="break-all">
                                    {t('productDetail.itemId')}:{' '}
                                    <span className="text-slate-200">{product.itemId}</span>
                                </div>
                            )}
                            {product.scrapedAt && (
                                <div>
                                    {t('productDetail.scrapedAt')}:{' '}
                                    <span className="text-slate-200">{product.scrapedAt}</span>
                                </div>
                            )}
                            {product.htmlFilePath && (
                                <div className="break-all">
                                    {t('productDetail.htmlPath')}:{' '}
                                    <span className="text-slate-300">{product.htmlFilePath}</span>
                                </div>
                            )}
                            {product.mediaFolderPath && (
                                <div className="break-all">
                                    {t('productDetail.mediaPath')}:{' '}
                                    <span className="text-slate-300">
                                        {product.mediaFolderPath}
                                    </span>
                                </div>
                            )}
                        </section>
                    </>
                )}
            </div>

            {/* LIGHTBOX */}
            {lightboxOpen && gallery.length > 0 && (
                <div
                    className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
                    onClick={() => setLightboxOpen(false)}
                >
                    <button
                        type="button"
                        onClick={() => setLightboxOpen(false)}
                        className="absolute top-4 right-4 bg-slate-800 hover:bg-slate-700 text-slate-100 px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer"
                    >
                        ✕ {t('productDetail.closeLightbox')}
                    </button>
                    {gallery.length > 1 && (
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                handlePrev();
                            }}
                            className="absolute left-4 bg-slate-800/80 hover:bg-slate-700 text-white px-3 py-2 rounded-xl text-lg cursor-pointer"
                        >
                            ◀
                        </button>
                    )}
                    <img
                        src={gallery[activeImageIdx]?.src || gallery[0].src}
                        alt=""
                        onClick={(e) => e.stopPropagation()}
                        className="max-w-full max-h-[90vh] object-contain rounded-xl"
                    />
                    {gallery.length > 1 && (
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                handleNext();
                            }}
                            className="absolute right-4 bg-slate-800/80 hover:bg-slate-700 text-white px-3 py-2 rounded-xl text-lg cursor-pointer"
                        >
                            ▶
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
