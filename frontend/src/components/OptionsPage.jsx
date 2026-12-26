import { useState, useEffect } from 'react';
import axios from 'axios';
import { SlSettings } from 'react-icons/sl';
import { FcAbout } from 'react-icons/fc';
import { useTranslation } from '../locales/LanguageContext';
import LanguageSelector from './LanguageSelector';
import ThemeSelector from './ThemeSelector';
import infoTranslations from '../locales/info.json';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5050';

const DEFAULT_ATLAS_URI =
    'mongodb+srv://<user_name>:<pasword>@clusterscraping.wjvcyio.mongodb.net';
const DEFAULT_LOCAL_URI = 'mongodb://localhost:27017';

const UI_TEXT = {
    uk: {
        optionsTitle: 'Налаштування',
        tabMongo: 'MongoDB',
        tabAbout: 'About',
        localHeading: 'Локальна MongoDB',
        atlasHeading: 'Atlas MongoDB',
        username: 'Логін (користувач)',
        password: 'Пароль',
        connectionUri: 'Посилання для підключення',
        localWarning:
            "Попередження: логін та пароль не є обов'язковими, якщо автентифікація не передбачена підключенням.",
        atlasHint:
            'Формат: mongodb+srv://<user_name>:<pasword>@clusterscraping.wjvcyio.mongodb.net',
        passwordSavedPlaceholder: 'Пароль збережено в backend/.env (введіть новий, щоб змінити)',
        clearPassword: 'Очистити пароль',
        passwordCleared: 'Пароль буде очищено після збереження',
        saveBtn: 'Зберегти налаштування (.env)',
        saving: 'Збереження...',
        saveSuccess: 'Налаштування успішно збережено в backend/.env',
        saveError: 'Помилка збереження',
        testBtn: 'Перевірити підключення',
        testing: 'Перевірка...',
        testOk: 'Підключення успішне',
        testFail: 'Помилка підключення',
        loading: 'Завантаження налаштувань...',
        envNote: 'Параметри зберігаються у файлі backend/.env.',
        statusReady: 'Готово до експорту',
        statusIncomplete: 'Заповніть обовʼязкові поля',
        showPass: 'Показати пароль',
        hidePass: 'Сховати пароль',
    },
    ru: {
        optionsTitle: 'Настройки',
        tabMongo: 'MongoDB',
        tabAbout: 'About',
        localHeading: 'Локальная MongoDB',
        atlasHeading: 'Atlas MongoDB',
        username: 'Логин (пользователь)',
        password: 'Пароль',
        connectionUri: 'Ссылка для подключения',
        localWarning:
            'Предупреждение: логин и пароль не являются обязательными, если аутентификация не предусмотрена подключением.',
        atlasHint:
            'Формат: mongodb+srv://<user_name>:<pasword>@clusterscraping.wjvcyio.mongodb.net',
        passwordSavedPlaceholder: 'Пароль сохранён в backend/.env (введите новый для замены)',
        clearPassword: 'Очистить пароль',
        passwordCleared: 'Пароль будет очищен после сохранения',
        saveBtn: 'Сохранить настройки (.env)',
        saving: 'Сохранение...',
        saveSuccess: 'Настройки успешно сохранены в backend/.env',
        saveError: 'Ошибка сохранения',
        testBtn: 'Проверить подключение',
        testing: 'Проверка...',
        testOk: 'Подключение успешно',
        testFail: 'Ошибка подключения',
        loading: 'Загрузка настроек...',
        envNote: 'Параметры сохраняются в файле backend/.env.',
        statusReady: 'Готово к экспорту',
        statusIncomplete: 'Заполните обязательные поля',
        showPass: 'Показать пароль',
        hidePass: 'Скрыть пароль',
    },
    en: {
        optionsTitle: 'Options',
        tabMongo: 'MongoDB',
        tabAbout: 'About',
        localHeading: 'Local MongoDB',
        atlasHeading: 'Atlas MongoDB',
        username: 'Username',
        password: 'Password',
        connectionUri: 'Connection URI',
        localWarning:
            'Note: username and password are optional if your connection does not require authentication.',
        atlasHint:
            'Format: mongodb+srv://<user_name>:<pasword>@clusterscraping.wjvcyio.mongodb.net',
        passwordSavedPlaceholder: 'Password saved in backend/.env (enter a new one to replace)',
        clearPassword: 'Clear password',
        passwordCleared: 'Password will be cleared upon saving',
        saveBtn: 'Save Settings (.env)',
        saving: 'Saving...',
        saveSuccess: 'Settings saved to backend/.env successfully',
        saveError: 'Failed to save settings',
        testBtn: 'Test Connection',
        testing: 'Testing...',
        testOk: 'Connection successful',
        testFail: 'Connection failed',
        loading: 'Loading settings...',
        envNote: 'Parameters are stored in backend/.env.',
        statusReady: 'Ready for export',
        statusIncomplete: 'Complete required fields',
        showPass: 'Show password',
        hidePass: 'Hide password',
    },
};

export default function OptionsPage() {
    const { currentLanguage } = useTranslation();
    const ui = UI_TEXT[currentLanguage] || UI_TEXT.en;
    const aboutInfo = infoTranslations[currentLanguage] || infoTranslations.en || infoTranslations.ru;

    const [activeTab, setActiveTab] = useState('mongodb');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [saveMessage, setSaveMessage] = useState(null);

    const [localConfig, setLocalConfig] = useState({
        enabled: false,
        user: '',
        password: '',
        uri: DEFAULT_LOCAL_URI,
        passwordConfigured: false,
        clearPassword: false,
    });

    const [atlasConfig, setAtlasConfig] = useState({
        enabled: false,
        user: '',
        password: '',
        uri: DEFAULT_ATLAS_URI,
        passwordConfigured: false,
        clearPassword: false,
    });

    const [showLocalPassword, setShowLocalPassword] = useState(false);
    const [showAtlasPassword, setShowAtlasPassword] = useState(false);
    const [testState, setTestState] = useState({
        local: { loading: false, status: null, message: '' },
        atlas: { loading: false, status: null, message: '' },
    });

    const applyServerSettings = (data) => {
        if (data?.local) {
            setLocalConfig({
                enabled: Boolean(data.local.enabled),
                user: data.local.user || '',
                password: '',
                uri: data.local.uri || DEFAULT_LOCAL_URI,
                passwordConfigured: Boolean(data.local.passwordConfigured),
                clearPassword: false,
            });
        }
        if (data?.atlas) {
            setAtlasConfig({
                enabled: Boolean(data.atlas.enabled),
                user: data.atlas.user || '',
                password: '',
                uri: data.atlas.uri || DEFAULT_ATLAS_URI,
                passwordConfigured: Boolean(data.atlas.passwordConfigured),
                clearPassword: false,
            });
        }
    };

    useEffect(() => {
        document.title = `${ui.optionsTitle} — eBay Structural Skeleton`;
    }, [ui.optionsTitle]);

    useEffect(() => {
        let mounted = true;
        axios
            .get(`${backendUrl}/api/settings/mongodb`)
            .then((res) => {
                if (mounted && res.data?.success) {
                    applyServerSettings(res.data);
                }
            })
            .catch((err) => {
                console.error('Failed to load MongoDB settings:', err);
            })
            .finally(() => {
                if (mounted) setLoading(false);
            });
        return () => {
            mounted = false;
        };
    }, []);

    const handleSave = async (e) => {
        e.preventDefault();
        setSaving(true);
        setSaveMessage(null);
        try {
            const res = await axios.post(`${backendUrl}/api/settings/mongodb`, {
                local: {
                    enabled: localConfig.enabled,
                    user: localConfig.user,
                    password: localConfig.password,
                    uri: localConfig.uri,
                    clearPassword: localConfig.clearPassword,
                },
                atlas: {
                    enabled: atlasConfig.enabled,
                    user: atlasConfig.user,
                    password: atlasConfig.password,
                    uri: atlasConfig.uri,
                    clearPassword: atlasConfig.clearPassword,
                },
            });
            if (res.data?.success) {
                applyServerSettings(res.data);
                setSaveMessage({ type: 'success', text: ui.saveSuccess });
                // Notify other open browser tabs (main workspace / matrix visualizer)
                localStorage.setItem('mongoSettingsUpdatedAt', Date.now().toString());
            } else {
                throw new Error(res.data?.error || ui.saveError);
            }
        } catch (err) {
            setSaveMessage({
                type: 'error',
                text: `${ui.saveError}: ${err.response?.data?.error || err.message}`,
            });
        } finally {
            setSaving(false);
        }
    };

    const handleTestConnection = async (target) => {
        const config = target === 'atlas' ? atlasConfig : localConfig;
        setTestState((prev) => ({
            ...prev,
            [target]: { loading: true, status: null, message: '' },
        }));
        try {
            const res = await axios.post(`${backendUrl}/api/settings/mongodb/test`, {
                target,
                config: {
                    user: config.user,
                    password: config.password,
                    uri: config.uri,
                    clearPassword: config.clearPassword,
                },
            });
            if (res.data?.success) {
                setTestState((prev) => ({
                    ...prev,
                    [target]: {
                        loading: false,
                        status: 'success',
                        message: `${ui.testOk}: ${res.data.target || ''}`,
                    },
                }));
            } else {
                throw new Error(res.data?.error || ui.testFail);
            }
        } catch (err) {
            setTestState((prev) => ({
                ...prev,
                [target]: {
                    loading: false,
                    status: 'error',
                    message: `${ui.testFail}: ${err.response?.data?.error || err.message}`,
                },
            }));
        }
    };

    const isLocalReady = Boolean(localConfig.uri.trim());
    const isAtlasReady = Boolean(
        atlasConfig.uri.trim() &&
            atlasConfig.user.trim() &&
            (atlasConfig.password.length > 0 ||
                (atlasConfig.passwordConfigured && !atlasConfig.clearPassword)),
    );

    const tabs = [
        {
            id: 'mongodb',
            title: ui.tabMongo,
            renderIcon: () => (
                <img
                    src="/svg/mongodb.svg"
                    alt="MongoDB"
                    width={24}
                    height={24}
                    className="w-6 h-6 shrink-0"
                />
            ),
        },
        {
            id: 'about',
            title: ui.tabAbout,
            renderIcon: () => <FcAbout size={24} className="shrink-0" />,
        },
    ];

    return (
        <div className="min-h-screen bg-slate-950 text-slate-100 p-4 sm:p-8 font-sans selection:bg-cyan-500 selection:text-slate-900">
            <div className="max-w-5xl mx-auto space-y-6">
                {/* Header */}
                <div className="bg-slate-900/40 backdrop-blur-md border border-slate-800/80 px-6 py-4 rounded-3xl shadow-2xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-center text-cyan-400">
                            <SlSettings size={20} />
                        </div>
                        <div>
                            <h1 className="text-xl sm:text-2xl font-extrabold bg-linear-to-r from-cyan-400 via-indigo-400 to-purple-500 bg-clip-text text-transparent">
                                {ui.optionsTitle}
                            </h1>
                            <p className="text-[11px] font-mono text-slate-500">
                                {ui.envNote}
                            </p>
                        </div>
                    </div>

                    <div className="self-end sm:self-auto flex items-center gap-2">
                        <ThemeSelector />
                        <LanguageSelector />
                    </div>
                </div>

                {/* Browser-style Trapezoid Tabs Container */}
                <div className="rounded-3xl overflow-hidden border border-slate-800/80 shadow-2xl">
                    {/* TAB STRIP */}
                    <div
                        className="angular-tab-strip flex items-end overflow-x-auto angular-scroll px-0 pt-2"
                        dir="ltr"
                    >
                        {tabs.map((tab, index) => {
                            const selected = activeTab === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setActiveTab(tab.id)}
                                    title={tab.title}
                                    className={`angular-tab flex items-center gap-2.5 shrink-0 cursor-pointer select-none ${
                                        selected ? 'angular-active' : 'angular-inactive'
                                    }`}
                                    style={{ zIndex: selected ? 10 : index + 1 }}
                                >
                                    {tab.renderIcon()}
                                    <span className="text-sm font-semibold whitespace-nowrap">
                                        {tab.title}
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    {/* TAB CONTENT */}
                    <div className="angular-tab-content min-h-[380px] p-6 sm:p-8">
                        {activeTab === 'mongodb' && (
                            <>
                                {loading ? (
                                    <div className="py-16 text-center text-sm font-mono text-slate-400">
                                        {ui.loading}
                                    </div>
                                ) : (
                                    <form onSubmit={handleSave} className="space-y-8">
                                        {/* SECTION 1: LOCAL MONGODB */}
                                        <section className="rounded-2xl border border-slate-800 bg-slate-950/50 p-5 sm:p-6 space-y-5">
                                            <div className="flex flex-wrap items-center justify-between gap-3">
                                                <label className="flex items-center gap-3 cursor-pointer select-none">
                                                    <input
                                                        type="checkbox"
                                                        checked={localConfig.enabled}
                                                        onChange={(e) =>
                                                            setLocalConfig((prev) => ({
                                                                ...prev,
                                                                enabled: e.target.checked,
                                                            }))
                                                        }
                                                        className="w-4 h-4 rounded accent-emerald-500 cursor-pointer"
                                                    />
                                                    <span className="text-sm font-bold text-slate-100">
                                                        Use Save in MongoDB
                                                    </span>
                                                </label>

                                                <span
                                                    className={`text-[11px] font-mono px-2.5 py-1 rounded-lg border ${
                                                        isLocalReady
                                                            ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/30'
                                                            : 'bg-amber-500/10 text-amber-500 border-amber-500/30'
                                                    }`}
                                                >
                                                    {isLocalReady
                                                        ? ui.statusReady
                                                        : ui.statusIncomplete}
                                                </span>
                                            </div>

                                            <div className="space-y-4">
                                                <div>
                                                    <label className="block text-xs font-mono text-slate-400 mb-1.5">
                                                        {ui.username}
                                                    </label>
                                                    <input
                                                        type="text"
                                                        value={localConfig.user}
                                                        onChange={(e) =>
                                                            setLocalConfig((prev) => ({
                                                                ...prev,
                                                                user: e.target.value,
                                                            }))
                                                        }
                                                        autoComplete="off"
                                                        className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-200 font-mono focus:outline-none focus:border-cyan-500/60"
                                                    />
                                                </div>

                                                <div>
                                                    <div className="flex items-center justify-between mb-1.5">
                                                        <label className="block text-xs font-mono text-slate-400">
                                                            {ui.password}
                                                        </label>
                                                        {localConfig.passwordConfigured &&
                                                            !localConfig.clearPassword && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        setLocalConfig((prev) => ({
                                                                            ...prev,
                                                                            password: '',
                                                                            clearPassword: true,
                                                                        }))
                                                                    }
                                                                    className="text-[11px] font-mono text-rose-400 hover:underline cursor-pointer"
                                                                >
                                                                    {ui.clearPassword}
                                                                </button>
                                                            )}
                                                    </div>
                                                    <div className="relative">
                                                        <input
                                                            type={
                                                                showLocalPassword
                                                                    ? 'text'
                                                                    : 'password'
                                                            }
                                                            value={localConfig.password}
                                                            onChange={(e) =>
                                                                setLocalConfig((prev) => ({
                                                                    ...prev,
                                                                    password: e.target.value,
                                                                    clearPassword: false,
                                                                }))
                                                            }
                                                            placeholder={
                                                                localConfig.clearPassword
                                                                    ? ui.passwordCleared
                                                                    : localConfig.passwordConfigured
                                                                      ? ui.passwordSavedPlaceholder
                                                                      : ''
                                                            }
                                                            autoComplete="new-password"
                                                            className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 pr-16 text-sm text-slate-200 font-mono focus:outline-none focus:border-cyan-500/60"
                                                        />
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                setShowLocalPassword((p) => !p)
                                                            }
                                                            className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-mono text-slate-400 hover:text-cyan-400 cursor-pointer"
                                                            aria-label={
                                                                showLocalPassword
                                                                    ? ui.hidePass
                                                                    : ui.showPass
                                                            }
                                                        >
                                                            {showLocalPassword ? '🙈' : '👁'}
                                                        </button>
                                                    </div>
                                                </div>

                                                <div>
                                                    <label className="block text-xs font-mono text-slate-400 mb-1.5">
                                                        {ui.connectionUri}
                                                    </label>
                                                    <input
                                                        type="text"
                                                        value={localConfig.uri}
                                                        onChange={(e) =>
                                                            setLocalConfig((prev) => ({
                                                                ...prev,
                                                                uri: e.target.value,
                                                            }))
                                                        }
                                                        placeholder={DEFAULT_LOCAL_URI}
                                                        className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-200 font-mono focus:outline-none focus:border-cyan-500/60"
                                                    />
                                                </div>
                                            </div>

                                            <div className="rounded-xl border border-amber-500/30 bg-amber-950/30 px-4 py-3 text-xs text-amber-300">
                                                ⚠️ {ui.localWarning}
                                            </div>

                                            <div className="flex flex-wrap items-center gap-3">
                                                <button
                                                    type="button"
                                                    onClick={() => handleTestConnection('local')}
                                                    disabled={testState.local.loading || !isLocalReady}
                                                    className="bg-slate-900 border border-slate-700 hover:border-cyan-500/60 text-slate-200 font-mono text-xs px-4 py-2 rounded-xl transition-colors disabled:opacity-40 cursor-pointer"
                                                >
                                                    {testState.local.loading
                                                        ? ui.testing
                                                        : ui.testBtn}
                                                </button>
                                                {testState.local.status && (
                                                    <span
                                                        className={`text-xs font-mono ${
                                                            testState.local.status === 'success'
                                                                ? 'text-emerald-500'
                                                                : 'text-rose-400'
                                                        }`}
                                                    >
                                                        {testState.local.message}
                                                    </span>
                                                )}
                                            </div>
                                        </section>

                                        {/* SECTION 2: ATLAS MONGODB */}
                                        <section className="rounded-2xl border border-slate-800 bg-slate-950/50 p-5 sm:p-6 space-y-5">
                                            <div className="flex flex-wrap items-center justify-between gap-3">
                                                <label className="flex items-center gap-3 cursor-pointer select-none">
                                                    <input
                                                        type="checkbox"
                                                        checked={atlasConfig.enabled}
                                                        onChange={(e) =>
                                                            setAtlasConfig((prev) => ({
                                                                ...prev,
                                                                enabled: e.target.checked,
                                                            }))
                                                        }
                                                        className="w-4 h-4 rounded accent-emerald-500 cursor-pointer"
                                                    />
                                                    <span className="text-sm font-bold text-slate-100">
                                                        Use Save in Atlas
                                                    </span>
                                                </label>

                                                <span
                                                    className={`text-[11px] font-mono px-2.5 py-1 rounded-lg border ${
                                                        isAtlasReady
                                                            ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/30'
                                                            : 'bg-amber-500/10 text-amber-500 border-amber-500/30'
                                                    }`}
                                                >
                                                    {isAtlasReady
                                                        ? ui.statusReady
                                                        : ui.statusIncomplete}
                                                </span>
                                            </div>

                                            <div className="space-y-4">
                                                <div>
                                                    <label className="block text-xs font-mono text-slate-400 mb-1.5">
                                                        {ui.username}
                                                    </label>
                                                    <input
                                                        type="text"
                                                        value={atlasConfig.user}
                                                        onChange={(e) =>
                                                            setAtlasConfig((prev) => ({
                                                                ...prev,
                                                                user: e.target.value,
                                                            }))
                                                        }
                                                        autoComplete="off"
                                                        className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-200 font-mono focus:outline-none focus:border-cyan-500/60"
                                                    />
                                                </div>

                                                <div>
                                                    <div className="flex items-center justify-between mb-1.5">
                                                        <label className="block text-xs font-mono text-slate-400">
                                                            {ui.password}
                                                        </label>
                                                        {atlasConfig.passwordConfigured &&
                                                            !atlasConfig.clearPassword && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        setAtlasConfig((prev) => ({
                                                                            ...prev,
                                                                            password: '',
                                                                            clearPassword: true,
                                                                        }))
                                                                    }
                                                                    className="text-[11px] font-mono text-rose-400 hover:underline cursor-pointer"
                                                                >
                                                                    {ui.clearPassword}
                                                                </button>
                                                            )}
                                                    </div>
                                                    <div className="relative">
                                                        <input
                                                            type={
                                                                showAtlasPassword
                                                                    ? 'text'
                                                                    : 'password'
                                                            }
                                                            value={atlasConfig.password}
                                                            onChange={(e) =>
                                                                setAtlasConfig((prev) => ({
                                                                    ...prev,
                                                                    password: e.target.value,
                                                                    clearPassword: false,
                                                                }))
                                                            }
                                                            placeholder={
                                                                atlasConfig.clearPassword
                                                                    ? ui.passwordCleared
                                                                    : atlasConfig.passwordConfigured
                                                                      ? ui.passwordSavedPlaceholder
                                                                      : ''
                                                            }
                                                            autoComplete="new-password"
                                                            className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 pr-16 text-sm text-slate-200 font-mono focus:outline-none focus:border-cyan-500/60"
                                                        />
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                setShowAtlasPassword((p) => !p)
                                                            }
                                                            className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-mono text-slate-400 hover:text-cyan-400 cursor-pointer"
                                                            aria-label={
                                                                showAtlasPassword
                                                                    ? ui.hidePass
                                                                    : ui.showPass
                                                            }
                                                        >
                                                            {showAtlasPassword ? '🙈' : '👁'}
                                                        </button>
                                                    </div>
                                                </div>

                                                <div>
                                                    <label className="block text-xs font-mono text-slate-400 mb-1.5">
                                                        {ui.connectionUri}
                                                    </label>
                                                    <input
                                                        type="text"
                                                        value={atlasConfig.uri}
                                                        onChange={(e) =>
                                                            setAtlasConfig((prev) => ({
                                                                ...prev,
                                                                uri: e.target.value,
                                                            }))
                                                        }
                                                        placeholder={DEFAULT_ATLAS_URI}
                                                        className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-200 font-mono focus:outline-none focus:border-cyan-500/60"
                                                    />
                                                    <p className="mt-1.5 text-[11px] font-mono text-slate-500 break-all">
                                                        {ui.atlasHint}
                                                    </p>
                                                </div>
                                            </div>

                                            <div className="flex flex-wrap items-center gap-3">
                                                <button
                                                    type="button"
                                                    onClick={() => handleTestConnection('atlas')}
                                                    disabled={testState.atlas.loading || !isAtlasReady}
                                                    className="bg-slate-900 border border-slate-700 hover:border-cyan-500/60 text-slate-200 font-mono text-xs px-4 py-2 rounded-xl transition-colors disabled:opacity-40 cursor-pointer"
                                                >
                                                    {testState.atlas.loading
                                                        ? ui.testing
                                                        : ui.testBtn}
                                                </button>
                                                {testState.atlas.status && (
                                                    <span
                                                        className={`text-xs font-mono ${
                                                            testState.atlas.status === 'success'
                                                                ? 'text-emerald-500'
                                                                : 'text-rose-400'
                                                        }`}
                                                    >
                                                        {testState.atlas.message}
                                                    </span>
                                                )}
                                            </div>
                                        </section>

                                        {/* SAVE BAR */}
                                        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-800/70">
                                            <div className="text-xs font-mono">
                                                {saveMessage && (
                                                    <span
                                                        className={
                                                            saveMessage.type === 'success'
                                                                ? 'text-emerald-500'
                                                                : 'text-rose-400'
                                                        }
                                                    >
                                                        {saveMessage.text}
                                                    </span>
                                                )}
                                            </div>

                                            <button
                                                type="submit"
                                                disabled={saving}
                                                className="bg-linear-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white font-mono text-xs font-bold px-6 py-2.5 rounded-xl shadow-lg transition-all disabled:opacity-50 cursor-pointer"
                                            >
                                                {saving ? ui.saving : ui.saveBtn}
                                            </button>
                                        </div>
                                    </form>
                                )}
                            </>
                        )}

                        {activeTab === 'about' && (
                            <div className="flex flex-col items-center justify-center text-center py-12 px-4 max-w-2xl mx-auto space-y-5">
                                <FcAbout size={56} />
                                <h2 className="text-2xl font-bold text-slate-100">
                                    {aboutInfo.title}
                                </h2>
                                <p className="text-base leading-relaxed text-slate-300">
                                    {aboutInfo.description}
                                </p>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
