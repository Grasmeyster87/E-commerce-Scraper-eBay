import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { CardService } from './services/CardService';
import DataTable from './components/DataTable';
import Sidebar from './components/Sidebar';
import ProductCard from './components/ProductCard';
import ProgressModal from './components/ProgressModal';
import LinkCheckingModal from './components/LinkCheckingModal';
import ExistingTableScrapeModal from './components/ExistingTableScrapeModal';
import LanguageSelector from './components/LanguageSelector';
import ThemeSelector from './components/ThemeSelector';
import OptionsPage from './components/OptionsPage';
import ProductDetailPage from './components/ProductDetailPage';
import { SlSettings } from 'react-icons/sl';
import { useTranslation } from './locales/LanguageContext';

// API backend endpoint fallback from environment variables
const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5050';

/**
 * Automatically detects whether the user input is a direct URL ('link')
 * or a keyword text query ('query').
 * @param {string} input
 * @returns {'link' | 'query'}
 */
const detectSearchMode = (input) => {
    if (!input || typeof input !== 'string') return 'query';
    const trimmed = input.trim();
    if (!trimmed) return 'query';

    // Explicit HTTP/HTTPS protocol is always treated as a direct link
    if (/^https?:\/\//i.test(trimmed)) return 'link';

    // Text with spaces without an explicit protocol is treated as a search query
    if (/\s/.test(trimmed)) return 'query';

    // Domain starting with www.
    if (/^www\.[a-z0-9-]+(\.[a-z]{2,})+/i.test(trimmed)) return 'link';

    // Direct eBay domain or domain.tld/path URL without protocol
    if (
        /^(?:[a-z0-9-]+\.)*(?:ebay\.[a-z.]{2,}|[a-z0-9-]+\.(?:com|net|org|ua|de|uk|co\.uk|fr|it|es|pl|ca|au|io))(?:\/|\?|#|$)/i.test(
            trimmed,
        )
    ) {
        return 'link';
    }
    if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*/i.test(trimmed)) {
        return 'link';
    }

    return 'query';
};

/**
 * Main Application Component
 * Manages the state, scraping orchestration, and SQLite3 database synchronization
 * for the eBay structural skeleton parsing tool.
 */
function MainApp() {
    const { t, isRTL } = useTranslation();

    // Enabled & fully configured MongoDB / Atlas / PostgreSQL export targets from backend/.env
    const [mongoTargets, setMongoTargets] = useState({
        local: false,
        atlas: false,
    });
    const [postgresEnabled, setPostgresEnabled] = useState(false);

    const fetchMongoTargets = React.useCallback(() => {
        axios
            .get(`${backendUrl}/api/settings/mongodb`)
            .then((res) => {
                if (res.data?.success) {
                    setMongoTargets({
                        local: Boolean(
                            res.data.local?.enabled &&
                                res.data.local?.isConfigured,
                        ),
                        atlas: Boolean(
                            res.data.atlas?.enabled &&
                                res.data.atlas?.isConfigured,
                        ),
                    });
                }
            })
            .catch(() => {});
    }, []);

    const fetchPostgresTarget = React.useCallback(() => {
        axios
            .get(`${backendUrl}/api/settings/postgresql`)
            .then((res) => {
                if (res.data?.success) {
                    setPostgresEnabled(
                        Boolean(res.data.enabled && res.data.isConfigured),
                    );
                }
            })
            .catch(() => {});
    }, []);

    useEffect(() => {
        fetchMongoTargets();
        fetchPostgresTarget();
        const handleStorage = (e) => {
            if (e.key === 'mongoSettingsUpdatedAt') {
                fetchMongoTargets();
            }
            if (e.key === 'postgresSettingsUpdatedAt') {
                fetchPostgresTarget();
            }
        };
        const handleFocus = () => {
            fetchMongoTargets();
            fetchPostgresTarget();
        };
        window.addEventListener('storage', handleStorage);
        window.addEventListener('focus', handleFocus);
        return () => {
            window.removeEventListener('storage', handleStorage);
            window.removeEventListener('focus', handleFocus);
        };
    }, [fetchMongoTargets, fetchPostgresTarget]);

    const openOptionsInNewTab = () => {
        const url = `${window.location.origin}${window.location.pathname}?page=options`;
        window.open(url, '_blank', 'noopener,noreferrer');
    };

    const getLocalProductUrl = (cardId) => {
        if (!activeTable || !cardId) return null;
        const params = new URLSearchParams({
            page: 'product',
            table: activeTable,
            id: cardId,
        });
        if (dbSettings?.source === 'custom' && dbSettings?.customPath) {
            params.set('source', 'custom');
            params.set('customPath', dbSettings.customPath);
        }
        return `${window.location.pathname}?${params.toString()}`;
    };

    /**
     * SQLite3 Database settings state.
     * Persisted locally to maintain user configuration across page reloads.
     */
    const [dbSettings, setDbSettings] = useState(() => {
        const saved = localStorage.getItem('dbSettings');
        return saved
            ? JSON.parse(saved)
            : {
                  saveToDefault: true,
                  saveToCustom: false,
                  customPath: '',
                  loadLatestOnStart: true,
                  source: 'default',
              };
    });

    // Active SQLite database table name for the current scraping session
    const [activeTable, setActiveTable] = useState('');

    // Cumulative array storing all scraped cards accumulated during the session
    const [results, setResults] = useState([]);

    // UI routing state to toggle between standard card feed and spreadsheet data table
    const [isTableRoute, setIsTableRoute] = useState(false);

    // Search input query state, cached in localStorage
    const [query, setQuery] = useState(
        () => localStorage.getItem('savedQuery') || '',
    );

    // UI loading overlay and button lock state
    const [loading, setLoading] = useState(false);

    // State indicating if the automated multi-page scraping loop is running
    const [autoScraping, setAutoScraping] = useState(false);

    // Flag to enable/disable saving raw HTML snapshots for backend debugging
    const [saveDebugHtml, setSaveDebugHtml] = useState(false);

    // Target directory path for file exports (CSV, JSON, PDF, etc.)
    const [saveDir, setSaveDir] = useState('backend/data');

    // Scraper-specific pagination tracker (synchronized with target website state)
    const [pagination, setPagination] = useState({
        currentPage: 1,
        totalPages: 1,
        itemsPerPage: 60,
    });

    // Scraper automation configs
    const [scrapeAllPages, setScrapeAllPages] = useState(true);
    const [maxScrapePages, setMaxScrapePages] = useState(0);
    const [itemsPerPageSelection, setItemsPerPageSelection] = useState(60);

    // Product pages scraping automation configs
    const [scrapeProductPages, setScrapeProductPages] = useState(true);
    const [saveProductHtml, setSaveProductHtml] = useState(false);
    const [saveProductMedia, setSaveProductMedia] = useState(false);

    // Frontend-only pagination state for rendering localized chunks of accumulated data
    const [frontendPage, setFrontendPage] = useState(1);

    // Automatically detect search mode ('link' vs 'query') from input content
    const searchMode = detectSearchMode(query);

    // State for storing a list of all available tables in the database
    const [availableTables, setAvailableTables] = useState([]);
    /**
     * Refs to capture the absolute latest state variables inside async setTimeout loops.
     * Prevents stale closures during automated recursive scraping.
     */
    const autoScrapeRef = useRef(scrapeAllPages);
    const maxPagesRef = useRef(maxScrapePages);
    const stopMultiPageRef = useRef(false);
    const scrapeProductPagesRef = useRef(scrapeProductPages);
    const saveProductHtmlRef = useRef(saveProductHtml);
    const saveProductMediaRef = useRef(saveProductMedia);

    useEffect(() => {
        autoScrapeRef.current = scrapeAllPages;
    }, [scrapeAllPages]);
    useEffect(() => {
        maxPagesRef.current = maxScrapePages;
    }, [maxScrapePages]);
    useEffect(() => {
        scrapeProductPagesRef.current = scrapeProductPages;
    }, [scrapeProductPages]);
    useEffect(() => {
        saveProductHtmlRef.current = saveProductHtml;
    }, [saveProductHtml]);
    useEffect(() => {
        saveProductMediaRef.current = saveProductMedia;
    }, [saveProductMedia]);

    // Cache state modifications to localStorage
    useEffect(() => {
        localStorage.setItem('dbSettings', JSON.stringify(dbSettings));
    }, [dbSettings]);

    useEffect(() => {
        localStorage.setItem('savedQuery', query);
    }, [query]);

    /**
     * Auto-load effect.
     * Restores the latest active database table and its cards on application startup.
     */
    // 1. Create a ref to capture the current config object
    const dbSettingsRef = useRef(dbSettings);

    // 2. Synchronize the ref whenever settings change (lightweight in-memory operation)
    useEffect(() => {
        dbSettingsRef.current = dbSettings;
    }, [dbSettings]);

    // 3. Auto-load effect is now fully ESLint-clean (no mutable deps)
    useEffect(() => {
        if (dbSettings.loadLatestOnStart) {
            // Pass the ref's current value in the request payload
            axios
                .post(`${backendUrl}/api/tables/latest`, {
                    dbSettings: dbSettingsRef.current,
                })
                .then((res) => {
                    if (res.data.tableName) {
                        setActiveTable(res.data.tableName);

                        axios
                            .post(`${backendUrl}/api/cards/list`, {
                                dbSettings: dbSettingsRef.current, // also sourced from the ref
                                tableName: res.data.tableName,
                                page: 1,
                                limit: 100000,
                            })
                            .then((cardsRes) => {
                                setResults(cardsRes.data.cards);
                                setFrontendPage(1);
                                fetchAvailableTables();
                            });
                    }
                })
                .catch((err) =>
                    console.error(
                        'Failed to auto-load latest SQLite table:',
                        err,
                    ),
                );
        }
        // Only watch triggers that should genuinely initiate a database reload
    }, [dbSettings.source, dbSettings.loadLatestOnStart]);

    // Pagination delay queue state (default 3000ms)
    const [pageDelays, setPageDelays] = useState([3000]);

    // Ref to stay synchronized inside async scraping loops
    const pageDelaysRef = useRef(pageDelays);

    useEffect(() => {
        pageDelaysRef.current = pageDelays;
    }, [pageDelays]);
    /**
     * Loads a list of all tables from the database and their number of cards.
     */
    const fetchAvailableTables = () => {
        axios
            .post(`${backendUrl}/api/tables/list`, {
                dbSettings: dbSettingsRef.current,
            })
            .then((res) => setAvailableTables(res.data.tables || []))
            .catch((err) => console.error('Failed to fetch tables:', err));
    };

    /**
     * Loads the contents of the selected table from the drop-down list.
     */
    const handleLoadTable = async (tableName) => {
        if (!tableName) return;
        setLoading(true);
        try {
            setActiveTable(tableName);
            const res = await axios.post(`${backendUrl}/api/cards/list`, {
                dbSettings,
                tableName,
                page: 1,
                limit: 100000,
            });
            setResults(res.data.cards);
            setFrontendPage(1);
            setPagination({ currentPage: 1, totalPages: 1, itemsPerPage: 60 });
        } catch (err) {
            alert(t('app.loadTableError', { error: err.message }));
        } finally {
            setLoading(false);
        }
    };

    /**
     * Core Scraping Orchestration Function.
     * Communicates with backend Puppeteer service to execute initial search or fetch next pages.
     * When multi-page search and product scraping are both active, collects all requested search pages first,
     * then starts detailed product page scraping for every accumulated card.
     * @param {string} action - Scraper command ('search' | 'next')
     */
    const handleScrape = async (action = 'search') => {
        const trimmedQuery = query.trim();
        if (!trimmedQuery && action === 'search')
            return alert(t('app.queryAlert'));

        setLoading(true);
        if (action === 'search') {
            stopMultiPageRef.current = false;
        }

        const detectedMode = detectSearchMode(trimmedQuery);
        const waitWithCancel = async (ms) => {
            const step = 250;
            let elapsed = 0;
            while (elapsed < ms && !stopMultiPageRef.current) {
                await new Promise((r) => setTimeout(r, Math.min(step, ms - elapsed)));
                elapsed += step;
            }
        };

        try {
            const response = await axios.post(`${backendUrl}/api/scrape`, {
                query: trimmedQuery,
                searchMode: detectedMode,
                saveDebugHtml,
                action,
                itemsPerPage: itemsPerPageSelection,
                dbSettings,
                activeTable,
                pageDelays: pageDelaysRef.current,
                currentPage: pagination.currentPage,
                scrapeProductPages: scrapeProductPagesRef.current,
                saveProductHtml: saveProductHtmlRef.current,
                saveProductMedia: saveProductMediaRef.current,
                deferProductScraping: scrapeProductPagesRef.current,
            });

            if (!response.data.success)
                throw new Error(response.data.error || 'Server error');

            const newTableName = response.data.tableName;
            const firstData = response.data.data || [];
            const firstPagination = response.data.pagination || {
                currentPage: 1,
                totalPages: 1,
                itemsPerPage: itemsPerPageSelection,
            };

            if (action === 'search' && !newTableName) {
                setActiveTable('');
                setResults([]);
                setPagination(firstPagination);
                setAutoScraping(false);
                return;
            }

            if (action === 'search') {
                setActiveTable(newTableName);
                setResults(firstData);
                setFrontendPage(1);
            } else {
                setResults((prev) => [...prev, ...firstData]);
            }

            setPagination(firstPagination);

            // Manual single next-page step
            if (action !== 'search') {
                if (scrapeProductPagesRef.current && firstData.length > 0) {
                    setScrapeModalConfig({
                        isOpen: true,
                        tableName: newTableName || activeTable,
                        autoStart: true,
                        mode: 'existing',
                        isCollectingPages: false,
                        pagesProgress: {
                            scrapedPages: firstPagination.currentPage || 1,
                            plannedPages: firstPagination.currentPage || 1,
                            totalItems: (results?.length || 0) + firstData.length,
                        },
                        collectionLogs: [],
                    });
                }
                return;
            }

            const computeTargetLimit = (pg) => {
                const availTotal = pg?.totalPages || pg?.currentPage || 1;
                if (autoScrapeRef.current) return availTotal;
                const bounded = Math.max(1, maxPagesRef.current || 1);
                return Math.min(bounded, availTotal);
            };

            let targetPagesLimit = computeTargetLimit(firstPagination);
            const isMultiPageEnabled =
                autoScrapeRef.current || (maxPagesRef.current || 1) > 1;
            const willContinuePages =
                !stopMultiPageRef.current &&
                isMultiPageEnabled &&
                (firstPagination.currentPage || 1) < targetPagesLimit;

            let scrapedPagesCount = 1;
            let accumulatedItemsCount = firstData.length;

            if (scrapeProductPagesRef.current && firstData.length > 0) {
                const initialLogs = willContinuePages
                    ? [
                          {
                              type: 'info',
                              text: t('existingTableScrape.logNewSearchStarted', {
                                  tableName: newTableName,
                              }),
                          },
                          {
                              type: 'info',
                              text: t('existingTableScrape.logPageCollected', {
                                  page: 1,
                                  totalPages: targetPagesLimit,
                                  added: firstData.length,
                                  totalItems: accumulatedItemsCount,
                              }),
                          },
                      ]
                    : [];

                setScrapeModalConfig({
                    isOpen: true,
                    tableName: newTableName,
                    autoStart: !willContinuePages,
                    mode: 'new_search',
                    isCollectingPages: willContinuePages,
                    pagesProgress: {
                        scrapedPages: 1,
                        plannedPages: targetPagesLimit,
                        totalItems: accumulatedItemsCount,
                    },
                    collectionLogs: initialLogs,
                });
            }

            if (willContinuePages) {
                setAutoScraping(true);
                let latestPagination = firstPagination;

                while (
                    !stopMultiPageRef.current &&
                    (latestPagination.currentPage || 1) <
                        computeTargetLimit(latestPagination)
                ) {
                    await waitWithCancel(3000);
                    if (stopMultiPageRef.current) break;

                    try {
                        const nextRes = await axios.post(`${backendUrl}/api/scrape`, {
                            query: trimmedQuery,
                            searchMode: detectedMode,
                            saveDebugHtml,
                            action: 'next',
                            itemsPerPage: itemsPerPageSelection,
                            dbSettings,
                            activeTable: newTableName,
                            pageDelays: pageDelaysRef.current,
                            currentPage: latestPagination.currentPage,
                            scrapeProductPages: scrapeProductPagesRef.current,
                            saveProductHtml: saveProductHtmlRef.current,
                            saveProductMedia: saveProductMediaRef.current,
                            deferProductScraping: scrapeProductPagesRef.current,
                        });

                        if (!nextRes.data.success) {
                            throw new Error(nextRes.data.error || 'Server error');
                        }

                        const nextData = nextRes.data.data || [];
                        latestPagination = nextRes.data.pagination || {
                            ...latestPagination,
                            currentPage: (latestPagination.currentPage || 1) + 1,
                        };
                        scrapedPagesCount += 1;
                        accumulatedItemsCount += nextData.length;
                        targetPagesLimit = computeTargetLimit(latestPagination);

                        if (nextData.length > 0) {
                            setResults((prev) => [...prev, ...nextData]);
                        }
                        setPagination(latestPagination);

                        if (scrapeProductPagesRef.current) {
                            setScrapeModalConfig((prev) => ({
                                ...prev,
                                pagesProgress: {
                                    scrapedPages: scrapedPagesCount,
                                    plannedPages: targetPagesLimit,
                                    totalItems: accumulatedItemsCount,
                                },
                                collectionLogs: [
                                    ...(prev.collectionLogs || []),
                                    {
                                        type: nextData.length > 0 ? 'info' : 'warning',
                                        text: t('existingTableScrape.logPageCollected', {
                                            page: scrapedPagesCount,
                                            totalPages: targetPagesLimit,
                                            added: nextData.length,
                                            totalItems: accumulatedItemsCount,
                                        }),
                                    },
                                ],
                            }));
                        }

                        if (nextData.length === 0) {
                            break;
                        }
                    } catch (pageErr) {
                        console.error('Multi-page scraping step failure:', pageErr);
                        if (scrapeProductPagesRef.current) {
                            setScrapeModalConfig((prev) => ({
                                ...prev,
                                collectionLogs: [
                                    ...(prev.collectionLogs || []),
                                    {
                                        type: 'warning',
                                        text: t('existingTableScrape.serverError', {
                                            message: pageErr.message,
                                        }),
                                    },
                                ],
                            }));
                        }
                        break;
                    }
                }

                setAutoScraping(false);

                if (scrapeProductPagesRef.current) {
                    const wasCancelled = stopMultiPageRef.current;
                    setScrapeModalConfig((prev) => ({
                        ...prev,
                        isCollectingPages: false,
                        autoStart: !wasCancelled,
                        pagesProgress: {
                            scrapedPages: scrapedPagesCount,
                            plannedPages: scrapedPagesCount,
                            totalItems: accumulatedItemsCount,
                        },
                        collectionLogs: wasCancelled
                            ? [
                                  ...(prev.collectionLogs || []),
                                  {
                                      type: 'warning',
                                      text: t('existingTableScrape.logCollectionStopped'),
                                  },
                              ]
                            : prev.collectionLogs,
                    }));
                }
            } else {
                setAutoScraping(false);
            }
        } catch (error) {
            console.error('Scraping handler failure:', error);
            setAutoScraping(false);
            alert(t('app.errorOccurred', { error: error.message }));
        } finally {
            setLoading(false);
            fetchAvailableTables();
        }
    };

    const handleDeleteActiveTable = async () => {
        if (!activeTable) return;

        const confirmDelete = window.confirm(
            t('app.deleteTableConfirm', { tableName: activeTable }),
        );
        if (!confirmDelete) return;

        try {
            setLoading(true);
            // Delete the table and pass dbSettings via the axios data property
            await axios.delete(`${backendUrl}/api/tables/${activeTable}`, {
                data: { dbSettings: dbSettingsRef.current },
            });

            // Refresh the tables list
            setAvailableTables((prev) =>
                prev.filter((t) => t.name !== activeTable),
            );
            if (scrapeModalConfig.isOpen && scrapeModalConfig.tableName === activeTable) {
                setScrapeModalConfig((prev) => ({
                    ...prev,
                    isOpen: false,
                    isCollectingPages: false,
                }));
            }
            setActiveTable(''); // Reset active table
            setResults([]); // Clear displayed results
            setPagination({ currentPage: 1, totalPages: 1, itemsPerPage: itemsPerPageSelection });
            alert(t('app.deleteTableSuccess'));
        } catch (error) {
            console.error('Error deleting table:', error);
            alert(
                t('app.deleteTableFailed', {
                    error: error.response?.data?.error || error.message,
                }),
            );
        } finally {
            setLoading(false);
            fetchAvailableTables();
        }
    };
    
    // NEW: State for Link Checking Modal
    const [linkCheckState, setLinkCheckState] = useState({ isOpen: false, tableName: '' });

    const handleCheckLinks = () => {
        if (!activeTable) return;
        setLinkCheckState({ isOpen: true, tableName: activeTable });
    };

    // State for Product Scraping Interactive Modal (Existing Table & New Search)
    const [scrapeModalConfig, setScrapeModalConfig] = useState({
        isOpen: false,
        tableName: '',
        autoStart: false,
        mode: 'existing',
        isCollectingPages: false,
        pagesProgress: { scrapedPages: 0, plannedPages: 0, totalItems: 0 },
        collectionLogs: [],
    });

    const handleOpenScrapeExistingTable = () => {
        if (!activeTable) {
            alert(t('existingTableScrape.noActiveTableAlert') || 'Будь ласка, оберіть активну таблицю.');
            return;
        }
        setScrapeModalConfig({
            isOpen: true,
            tableName: activeTable,
            autoStart: false,
            mode: 'existing',
            isCollectingPages: false,
            pagesProgress: { scrapedPages: 0, plannedPages: 0, totalItems: 0 },
            collectionLogs: [],
        });
    };

    /**
     * Persists atomic card modifications directly to the backend SQLite3 database.
     * @param {Object} updatedCard - The modified card entity with updated field rules
     */
    const updateCardInDb = async (updatedCard) => {
        try {
            await axios.put(`${backendUrl}/api/cards/${updatedCard.id}`, {
                dbSettings,
                tableName: activeTable,
                updates: updatedCard,
            });
        } catch (err) {
            console.error(
                'Failed to sync card state update with SQLite3:',
                err,
            );
        }
    };

    /**
     * Higher-Order Helper to execute localized state mutations and automatically sync them to DB.
     * @param {Function} actionFunc - Pure function modifying the results array
     * @param {string} cardId - target identifier
     * @param {...any} args - Optional rest parameters for the structural mutations
     */
    const handleActionAndSync = (actionFunc, cardId, ...args) => {
        const newResults = actionFunc(results, cardId, ...args);
        setResults(newResults);
        const updatedCard = newResults.find((c) => c.id === cardId);
        if (updatedCard) updateCardInDb(updatedCard);
    };

    // Component-to-DB synced event dispatchers for processing options
    const toggleCardCheck = (id) =>
        handleActionAndSync(
            (res, cid) =>
                res.map((c) =>
                    c.id === cid ? { ...c, cardChecked: !c.cardChecked } : c,
                ),
            id,
        );
    const toggleUniquenessCheck = (id) =>
        handleActionAndSync(
            (res, cid) =>
                res.map((c) =>
                    c.id === cid ? { ...c, uniqueness: !c.uniqueness } : c,
                ),
            id,
        );
    const toggleCleanText = (id) =>
        handleActionAndSync(CardService.toggleCleanText, id);
    const toggleLinkSave = (id, field) =>
        handleActionAndSync(CardService.toggleLinkSave, id, field);
    const handleDepthChange = (id, val) =>
        handleActionAndSync(CardService.handleDepthChange, id, val);
    const toggleLineCheck = (id, lineIdx) =>
        handleActionAndSync(CardService.toggleLineCheck, id, lineIdx);

    /**
     * Clears UI workspace context without affecting safe historical SQLite entries.
     */
    const handleClear = () => {
        if (
            window.confirm(
                t('app.clearConfirm'),
            )
        ) {
            setActiveTable('');
            setResults([]);
            setQuery('');
            setPagination({ currentPage: 1, totalPages: 1, itemsPerPage: 60 });
        }
    };

    /**
     * Dispatches standalone file format extraction tasks to server utility layer.
     * @param {string} format - Document format type ('csv' | 'json' | 'sqlite' | 'xml' | 'pdf')
     */
    const handleSaveData = async (format) => {
        if (!activeTable) return alert(t('app.noActiveTable'));
        try {
            let res;
            if (format === 'mongodb') {
                res = await axios.post(`${backendUrl}/api/save/mongodb`, {
                    dbSettings,
                    tableName: activeTable,
                    visualizerLayout,
                });
            } else if (format === 'atlas') {
                res = await axios.post(`${backendUrl}/api/save/atlas`, {
                    dbSettings,
                    tableName: activeTable,
                    visualizerLayout,
                });
            } else if (format === 'postgresql') {
                res = await axios.post(`${backendUrl}/api/save/postgresql`, {
                    dbSettings,
                    tableName: activeTable,
                    visualizerLayout,
                });
            } else {
                res = await axios.post(`${backendUrl}/api/save`, {
                    format,
                    directory: saveDir,
                    dbSettings,
                    tableName: activeTable,
                    visualizerLayout,
                });
            }
            if (res.data.success)
                alert(t('app.saveSuccess', { path: res.data.filePath }));
        } catch (error) {
            alert(
                t('app.saveError', {
                    error: error.response?.data?.error || error.message,
                }),
            );
        }
    };

    // Derived local frontend state logic for displaying strict chunks of cumulative session data
    const totalFrontendPages = Math.max(
        1,
        Math.ceil(results.length / itemsPerPageSelection),
    );
    const displayedResults = results.slice(
        (frontendPage - 1) * itemsPerPageSelection,
        frontendPage * itemsPerPageSelection,
    );

    // Dynamic state trackers for multi-format background export progress modal
    const [isProgressModalOpen, setIsProgressModalOpen] = useState(false);
    const [saveSteps, setSaveSteps] = useState([
        { id: 'csv', name: 'Export CSV', status: 'idle', path: '' },
        { id: 'json', name: 'Export JSON', status: 'idle', path: '' },
        { id: 'sqlite', name: 'Export SQLite3', status: 'idle', path: '' },
        { id: 'xml', name: 'Export XML', status: 'idle', path: '' },
        { id: 'pdf', name: 'Export PDF', status: 'idle', path: '' },
    ]);

    // NEW: State for Matrix Visualizer layout strategy to avoid naming conflict with global viewMode
    const [visualizerLayout, setVisualizerLayout] = React.useState(
        'structural_for_standart_date',
    );

    // NEW: Fetch saved visualization layout mode from SQLite service database configuration on mount
    React.useEffect(() => {
        fetch('http://localhost:5050/api/settings/visualizer-mode')
            .then((res) => res.json())
            .then((data) => {
                if (data && data.mode) {
                    setVisualizerLayout(data.mode);
                }
            })
            .catch((err) =>
                console.error('Failed to load visualizer settings:', err),
            );
    }, []);

    // Handle layout radio toggle actions and synchronize state to backend service SQLite store
    const handleVisualizerLayoutChange = async (mode) => {
        setVisualizerLayout(mode);
        try {
            await fetch('http://localhost:5050/api/settings/visualizer-mode', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mode }),
            });
        } catch (err) {
            console.error(
                'Failed to persist updated visualizer layout mode settings:',
                err,
            );
        }
    };

    /**
     * Asynchronously triggers serial exports for all supported document variations.
     * Iterates dynamically over target steps updating modal status tickers.
     */
    const handleSaveAllFormats = async () => {
        // Resolve target mapping logic based on visualizer format mode requirement
        const tableData =
            visualizerLayout === 'structural_for_standart_date'
                ? CardService.extractStandardTableData(results)
                : CardService.extractTableData(results);

        if (!tableData || tableData.length === 0)
            return alert(t('app.noExportData'));

        setIsProgressModalOpen(true);

        // Refresh latest MongoDB/Atlas/PostgreSQL settings from backend/.env before batch export
        let currentMongoTargets = mongoTargets;
        let currentPostgresEnabled = postgresEnabled;
        try {
            const cfgRes = await axios.get(`${backendUrl}/api/settings/mongodb`);
            if (cfgRes.data?.success) {
                currentMongoTargets = {
                    local: Boolean(
                        cfgRes.data.local?.enabled &&
                            cfgRes.data.local?.isConfigured,
                    ),
                    atlas: Boolean(
                        cfgRes.data.atlas?.enabled &&
                            cfgRes.data.atlas?.isConfigured,
                    ),
                };
                setMongoTargets(currentMongoTargets);
            }
        } catch (err) {
            console.warn('Failed to refresh MongoDB settings:', err.message);
        }
        try {
            const pgCfgRes = await axios.get(
                `${backendUrl}/api/settings/postgresql`,
            );
            if (pgCfgRes.data?.success) {
                currentPostgresEnabled = Boolean(
                    pgCfgRes.data.enabled && pgCfgRes.data.isConfigured,
                );
                setPostgresEnabled(currentPostgresEnabled);
            }
        } catch (err) {
            console.warn('Failed to refresh PostgreSQL settings:', err.message);
        }

        const formats = ['csv', 'json', 'sqlite', 'xml', 'pdf'];
        if (currentMongoTargets.local) formats.push('mongodb');
        if (currentMongoTargets.atlas) formats.push('atlas');
        if (currentPostgresEnabled) formats.push('postgresql');

        const stepLabels = {
            csv: 'Export CSV',
            json: 'Export JSON',
            sqlite: 'Export SQLite3',
            xml: 'Export XML',
            pdf: 'Export PDF',
            mongodb: 'MongoDB',
            atlas: 'MongoDB Atlas',
            postgresql: 'PostgreSQL',
        };

        setSaveSteps(
            formats.map((id) => ({
                id,
                name: stepLabels[id] || id,
                status: 'pending',
                path: '',
            })),
        );

        for (const format of formats) {
            setSaveSteps((prev) =>
                prev.map((step) =>
                    step.id === format
                        ? { ...step, status: 'processing' }
                        : step,
                ),
            );
            try {
                let response;
                if (format === 'mongodb') {
                    response = await axios.post(
                        `${backendUrl}/api/save/mongodb`,
                        {
                            dbSettings,
                            tableName: activeTable,
                            visualizerLayout,
                        },
                    );
                } else if (format === 'atlas') {
                    response = await axios.post(
                        `${backendUrl}/api/save/atlas`,
                        {
                            dbSettings,
                            tableName: activeTable,
                            visualizerLayout,
                        },
                    );
                } else if (format === 'postgresql') {
                    response = await axios.post(
                        `${backendUrl}/api/save/postgresql`,
                        {
                            dbSettings,
                            tableName: activeTable,
                            visualizerLayout,
                        },
                    );
                } else {
                    response = await axios.post(`${backendUrl}/api/save`, {
                        format,
                        directory: saveDir,
                        dbSettings,
                        tableName: activeTable,
                        visualizerLayout, // Append target visualization state variable
                    });
                }
                if (response.data.success) {
                    setSaveSteps((prev) =>
                        prev.map((step) =>
                            step.id === format
                                ? {
                                      ...step,
                                      status: 'success',
                                      path: response.data.filePath,
                                  }
                                : step,
                        ),
                    );
                } else
                    throw new Error(
                        response.data.error || 'Export loop failed',
                    );
            } catch (err) {
                setSaveSteps((prev) =>
                    prev.map((step) =>
                        step.id === format
                            ? { ...step, status: 'error', error: err.message }
                            : step,
                    ),
                );
            }
        }
    };

    /**
     * Mini-component rendering pagination controls and analytical item counters.
     */
    const PaginationBanner = () =>
        results.length > 0 && (
            <div className="bg-indigo-950/40 border border-indigo-500/30 p-4 rounded-2xl flex flex-wrap justify-between items-center text-sm font-semibold text-indigo-300 shadow-sm gap-4 mb-6">
                <div className="flex items-center gap-2">
                    <span>{t('app.scraperWebPage')}</span>
                    <span className="bg-indigo-500/20 px-3 py-1 rounded-md text-indigo-200 border border-indigo-500/30">
                        {pagination.currentPage} /{' '}
                        {pagination.totalPages || '?'}
                    </span>
                </div>
                <div className="flex items-center gap-4">
                    <span>{t('app.localViewLayout')}</span>
                    <button
                        onClick={() =>
                            setFrontendPage((p) => Math.max(1, p - 1))
                        }
                        disabled={frontendPage === 1}
                        className="bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 text-white px-3 py-1 rounded-md transition-colors"
                    >
                        ◀
                    </button>
                    <span className="bg-indigo-500/20 px-3 py-1 rounded-md text-indigo-200 border border-indigo-500/30">
                        {frontendPage} / {totalFrontendPages}
                    </span>
                    <button
                        onClick={() =>
                            setFrontendPage((p) =>
                                Math.min(totalFrontendPages, p + 1),
                            )
                        }
                        disabled={
                            frontendPage === totalFrontendPages ||
                            totalFrontendPages === 0
                        }
                        className="bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 text-white px-3 py-1 rounded-md transition-colors"
                    >
                        ▶
                    </button>
                </div>
                <div className="flex items-center gap-2">
                    <span>{t('app.accumulatedInTable')}</span>
                    <span className="bg-emerald-500/20 px-3 py-1 rounded-md text-emerald-300 border border-emerald-500/30">
                        {results.length} {t('app.units')}
                    </span>
                </div>
            </div>
        );

    // Spreadsheet display route view fallback
    if (isTableRoute) {
        return (
            <div className="min-h-screen bg-slate-950 text-slate-100 p-4 font-sans flex flex-col">
                <div className="flex items-center justify-between mb-4">
                    <h1 className="text-xl font-bold text-cyan-400">
                        {t('app.dataTableOutput')}
                    </h1>
                    <div className="flex items-center gap-2">
                        <ThemeSelector />
                        <LanguageSelector />
                    </div>
                </div>

                {/* TOP CONTROL BAR: Radio Buttons (Left) & Export Buttons (Right) */}
                <div className="flex items-center justify-between w-full mb-4 gap-4 flex-wrap">
                    {/* LEFT: Layout Strategy Toggle */}
                    <div className="flex items-center gap-4 text-xs font-semibold text-slate-300 bg-slate-900/50 p-2 rounded-xl border border-slate-800">
                        <span className="text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                            {t('app.layout')}
                        </span>
                        <label className="flex items-center gap-1.5 cursor-pointer hover:text-cyan-400 transition-colors">
                            <input
                                type="radio"
                                name="visualizer_layout_strategy"
                                value="structural_ierar_block"
                                checked={
                                    visualizerLayout ===
                                    'structural_ierar_block'
                                }
                                onChange={() =>
                                    handleVisualizerLayoutChange(
                                        'structural_ierar_block',
                                    )
                                }
                                className="w-3.5 h-3.5 accent-cyan-500 cursor-pointer"
                            />
                            <span>{t('app.hierarchicalBlocks')}</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer hover:text-cyan-400 transition-colors">
                            <input
                                type="radio"
                                name="visualizer_layout_strategy"
                                value="structural_for_standart_date"
                                checked={
                                    visualizerLayout ===
                                    'structural_for_standart_date'
                                }
                                onChange={() =>
                                    handleVisualizerLayoutChange(
                                        'structural_for_standart_date',
                                    )
                                }
                                className="w-3.5 h-3.5 accent-cyan-500 cursor-pointer"
                            />
                            <span>{t('app.standardColumns')}</span>
                        </label>
                    </div>

                    {/* RIGHT: Export Buttons */}
                    <div className="flex items-center gap-2 flex-wrap">
                        <button
                            onClick={handleSaveAllFormats}
                            className="bg-linear-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 text-white font-semibold text-xs py-2 px-4 rounded-xl shadow-lg transition-all"
                        >
                            {t('app.saveAllFormats')}
                        </button>
                        {mongoTargets.local && (
                            <button
                                type="button"
                                onClick={() => handleSaveData('mongodb')}
                                className="bg-slate-900 border border-emerald-500/40 hover:border-emerald-400 text-slate-200 text-[11px] font-bold py-1.5 px-3 rounded-lg hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
                            >
                                <img
                                    src="/svg/mongodb.svg"
                                    alt=""
                                    width={16}
                                    height={16}
                                    className="w-4 h-4 shrink-0"
                                />
                                <span>MongoDB</span>
                            </button>
                        )}
                        {mongoTargets.atlas && (
                            <button
                                type="button"
                                onClick={() => handleSaveData('atlas')}
                                className="bg-slate-900 border border-emerald-500/40 hover:border-emerald-400 text-slate-200 text-[11px] font-bold py-1.5 px-3 rounded-lg hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
                            >
                                <img
                                    src="/svg/mongodb.svg"
                                    alt=""
                                    width={16}
                                    height={16}
                                    className="w-4 h-4 shrink-0"
                                />
                                <span>Atlas</span>
                            </button>
                        )}
                        {postgresEnabled && (
                            <button
                                type="button"
                                onClick={() => handleSaveData('postgresql')}
                                className="bg-slate-900 border border-sky-500/40 hover:border-sky-400 text-slate-200 text-[11px] font-bold py-1.5 px-3 rounded-lg hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
                            >
                                <img
                                    src="/svg/postgresql%2024-24.svg"
                                    alt=""
                                    width={16}
                                    height={16}
                                    className="w-4 h-4 shrink-0"
                                />
                                <span>PostgreSQL</span>
                            </button>
                        )}
                        {['csv', 'json', 'sqlite', 'xml', 'pdf'].map((fmt) => (
                            <button
                                key={fmt}
                                onClick={() => handleSaveData(fmt)}
                                className="bg-slate-900 border border-slate-800 text-slate-300 text-[11px] font-bold py-1.5 px-3 rounded-lg uppercase hover:bg-slate-800 transition-colors"
                            >
                                {fmt}
                            </button>
                        ))}
                    </div>
                </div>

                <DataTable
                    results={results}
                    onDeleteRow={(id) => toggleCardCheck(id)}
                    onDeleteColumn={(p) =>
                        setResults((prev) => CardService.deleteColumn(prev, p))
                    }
                    onDeleteCell={(id, p) =>
                        setResults((prev) =>
                            CardService.deleteCell(prev, id, p),
                        )
                    }
                    itemsPerPageSelection={itemsPerPageSelection}
                    onClose={() => setIsTableRoute(false)}
                    visualizerLayout={visualizerLayout}
                    getLocalProductUrl={getLocalProductUrl}
                />

                <ProgressModal
                    isOpen={isProgressModalOpen}
                    onClose={() => setIsProgressModalOpen(false)}
                    saveSteps={saveSteps}
                />
            </div>
        );
    }

    // Main Workspace Layout
    return (
        <div className="min-h-screen bg-slate-950 text-slate-100 p-4 sm:p-8 font-sans selection:bg-cyan-500 selection:text-slate-900">
            <div className="max-w-400 mx-auto space-y-6">
                {/* Search & Main Configuration Bar */}
                <div className="bg-slate-900/40 backdrop-blur-md border border-slate-800/80 p-6 rounded-3xl shadow-2xl space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                        <h1 className="text-2xl sm:text-3xl font-extrabold bg-linear-to-r from-cyan-400 via-indigo-400 to-purple-500 bg-clip-text text-transparent">
                            {t('app.title')}
                        </h1>
                        {/* Dropdown with languages placed directly above the New Search button */}
                        <div className="self-end sm:self-auto flex items-center gap-2">
                            <ThemeSelector />
                            <LanguageSelector />
                            <button
                                type="button"
                                onClick={openOptionsInNewTab}
                                title="Options"
                                aria-label="Options"
                                className="group flex items-center justify-center bg-slate-950/80 hover:bg-slate-900/90 border border-slate-800 hover:border-cyan-500/50 p-2 rounded-xl text-slate-200 transition-all duration-200 shadow-lg shadow-black/20 focus:outline-none focus:ring-2 focus:ring-cyan-500/30 cursor-pointer theme-selector-btn"
                            >
                                <SlSettings className="w-[18px] h-[18px] text-slate-200 group-hover:text-cyan-400 transition-colors theme-selector-text" />
                            </button>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 focus-within:border-cyan-500/50 transition-colors">
                        <input
                            type="text"
                            className="flex-1 bg-transparent py-1 text-sm outline-none text-slate-200 placeholder-slate-600 min-w-0"
                            placeholder={t('app.searchPlaceholder')}
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) =>
                                e.key === 'Enter' && handleScrape('search')
                            }
                            disabled={loading}
                        />
                        {query.trim() && (
                            <span
                                className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold border select-none flex items-center gap-1.5 ${
                                    searchMode === 'link'
                                        ? 'bg-cyan-950/60 text-cyan-400 border-cyan-500/30'
                                        : 'bg-indigo-950/60 text-indigo-300 border-indigo-500/30'
                                }`}
                                dir={isRTL ? 'rtl' : 'ltr'}
                            >
                                <span>{searchMode === 'link' ? '🔗' : '🔍'}</span>
                                <span className="hidden sm:inline">
                                    {searchMode === 'link'
                                        ? t('app.searchByLink')
                                        : t('app.searchByQuery')}
                                </span>
                            </span>
                        )}
                    </div>
                </div>

                {/* Dashboard Split View */}
                <div className="flex flex-col lg:flex-row gap-6 items-start">
                    <Sidebar
                        saveDir={saveDir}
                        setSaveDir={setSaveDir}
                        openTableInNewTab={() => setIsTableRoute(true)}
                        results={results}
                        handleSaveAllFormats={handleSaveAllFormats}
                        handleSaveData={handleSaveData}
                        handleClear={handleClear}
                        pagination={pagination}
                        scrapeAllPages={scrapeAllPages}
                        setScrapeAllPages={setScrapeAllPages}
                        saveDebugHtml={saveDebugHtml}
                        setSaveDebugHtml={setSaveDebugHtml}
                        scrapeProductPages={scrapeProductPages}
                        setScrapeProductPages={setScrapeProductPages}
                        saveProductHtml={saveProductHtml}
                        setSaveProductHtml={setSaveProductHtml}
                        saveProductMedia={saveProductMedia}
                        setSaveProductMedia={setSaveProductMedia}
                        onNewSearch={() => handleScrape('search')}
                        onNextPage={() => handleScrape('next')}
                        loading={loading}
                        autoScraping={autoScraping}
                        maxScrapePages={maxScrapePages}
                        setMaxScrapePages={setMaxScrapePages}
                        itemsPerPageSelection={itemsPerPageSelection}
                        setItemsPerPageSelection={setItemsPerPageSelection}
                        dbSettings={dbSettings}
                        setDbSettings={setDbSettings}
                        activeTable={activeTable}
                        availableTables={availableTables}
                        handleLoadTable={handleLoadTable}
                        setPageDelays={setPageDelays}
                        handleDeleteActiveTable={handleDeleteActiveTable}
                        handleCheckLinks={handleCheckLinks}
                        handleScrapeExistingTable={handleOpenScrapeExistingTable}
                        mongoTargets={mongoTargets}
                        postgresEnabled={postgresEnabled}
                    />

                    {/* Content Section & Product List Feed */}
                    <main className="flex-1 w-full min-w-0">
                        {autoScraping && (
                            <div className="bg-amber-950/40 border border-amber-500/30 p-4 rounded-2xl flex items-center justify-between text-sm font-semibold text-amber-300 shadow-sm gap-4 mb-4 animate-pulse">
                                <div className="flex items-center gap-3">
                                    <span className="animate-spin inline-block">
                                        ⏳
                                    </span>
                                    <span>
                                        {t('app.autoScraping', {
                                            current: pagination.currentPage + 1,
                                            max:
                                                maxScrapePages > 0
                                                    ? Math.min(
                                                          maxScrapePages,
                                                          pagination.totalPages ||
                                                              maxScrapePages,
                                                      )
                                                    : pagination.totalPages,
                                        })}
                                    </span>
                                </div>
                                <button
                                    onClick={() => {
                                        stopMultiPageRef.current = true;
                                        setAutoScraping(false);
                                    }}
                                    className="bg-red-600 hover:bg-red-500 text-white px-4 py-1.5 rounded-lg text-xs font-bold transition-colors"
                                >
                                    {t('app.stop')}
                                </button>
                            </div>
                        )}
                        <PaginationBanner />

                        <div className="grid grid-cols-1 gap-6">
                            {displayedResults.map((card) => (
                                <ProductCard
                                    key={card.id}
                                    card={card}
                                    toggleCardCheck={toggleCardCheck}
                                    toggleUniquenessCheck={
                                        toggleUniquenessCheck
                                    }
                                    handleDepthChange={handleDepthChange}
                                    toggleCleanText={toggleCleanText}
                                    toggleLinkSave={toggleLinkSave}
                                    toggleLineCheck={toggleLineCheck}
                                    localProductUrl={getLocalProductUrl(card.id)}
                                />
                            ))}

                            {results.length === 0 && !loading && (
                                <div className="text-center text-slate-500 py-20 bg-slate-900/20 rounded-3xl border border-dashed border-slate-800">
                                    {t('app.emptyDashboard')}
                                </div>
                            )}

                            {results.length === 0 && loading && (
                                <div className="text-center text-slate-400 py-20 bg-slate-900/20 rounded-3xl border border-dashed border-slate-800/80 animate-pulse flex flex-col items-center justify-center gap-3">
                                    <span className="text-2xl animate-spin">⏳</span>
                                    <span>{t('app.scanning')}</span>
                                </div>
                            )}
                        </div>

                        <div className="mt-6">
                            <PaginationBanner />
                        </div>
                    </main>
                </div>
            </div>

            <LinkCheckingModal 
                isOpen={linkCheckState.isOpen}
                tableName={linkCheckState.tableName}
                dbSettings={dbSettings}
                onClose={(refresh, summary) => {
                    setLinkCheckState({ isOpen: false, tableName: '' });
                    
                    if (refresh && summary) {
                        if (summary.tableDropped) {
                            setActiveTable('');
                            setResults([]);
                            setAvailableTables((prev) =>
                                prev.filter((t) => t.name !== linkCheckState.tableName),
                            );
                        } else if (summary.deletedCount > 0) {
                            handleLoadTable(linkCheckState.tableName);
                        }
                    }
                    fetchAvailableTables();
                }}
            />

            <ExistingTableScrapeModal
                isOpen={scrapeModalConfig.isOpen}
                onClose={() => {
                    stopMultiPageRef.current = true;
                    setScrapeModalConfig((prev) => ({
                        ...prev,
                        isOpen: false,
                        isCollectingPages: false,
                    }));
                    fetchAvailableTables();
                }}
                onCancelCollection={() => {
                    stopMultiPageRef.current = true;
                }}
                tableName={scrapeModalConfig.tableName || activeTable}
                dbSettings={dbSettings}
                autoStart={scrapeModalConfig.autoStart}
                mode={scrapeModalConfig.mode}
                isCollectingPages={scrapeModalConfig.isCollectingPages}
                pagesProgress={scrapeModalConfig.pagesProgress}
                collectionLogs={scrapeModalConfig.collectionLogs}
                options={{
                    saveProductHtml,
                    saveProductMedia,
                    pageDelays,
                }}
            />

            <ProgressModal
                isOpen={isProgressModalOpen}
                onClose={() => setIsProgressModalOpen(false)}
                saveSteps={saveSteps}
            />
        </div>
    );
}

function App() {
    const pageParam =
        typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('page')
            : null;

    if (pageParam === 'options') {
        return <OptionsPage />;
    }

    if (pageParam === 'product') {
        return <ProductDetailPage />;
    }

    return <MainApp />;
}

export default App;
