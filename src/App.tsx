import { useEffect, useState, lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { api, applyTheme, getEffectiveThemeMode, getPublicConfig, setAuthModeCache, siteConfig } from './lib/api';
import { initialSiteMeta } from './lib/site-meta';
import { Navbar } from './components/Navbar';
import { Modal, Notification } from './components/Modal';
import { User, AlertType } from './types';

const Home = lazy(() => import('./lib/md-home').then((m) => ({ default: m.Home })));
const PostDetail = lazy(() => import('./lib/md-post-detail').then((m) => ({ default: m.PostDetail })));
// Login has no MdEditor/MdPreview, so it does not load md-editor-setup or its CSS.
const Login = lazy(() => import('./components/Login').then((m) => ({ default: m.Login })));
const Admin = lazy(() => import('./lib/md-admin').then((m) => ({ default: m.Admin })));

function RouteFallback() {
    return (
        <output data-testid="route-fallback" className="block p-8 text-center">
            Loading…
        </output>
    );
}

/** Restore session on first paint — JWT needs token; session mode may only have role/username. */
function readStoredUser(): User | null {
    try {
        const role = localStorage.getItem('role');
        const username = localStorage.getItem('username');
        const token = localStorage.getItem('token');
        // Session cookie mode stores role/username without a client token
        if (!role && !token) return null;
        if (!role && !username) return null;
        return {
            role: role || 'contributor',
            username: username || 'unknown'
        };
    } catch {
        return null;
    }
}

function expandFooterPlaceholders(template: string, siteName: string): string {
    const year = String(new Date().getFullYear());
    return template.replace(/\{year\}/g, year).replace(/\{siteName\}/g, siteName || 'MDWeb');
}

function App() {
    // Synchronous hydrate so refresh on /admin does not flash-redirect to login
    const [user, setUser] = useState<User | null>(() => readStoredUser());
    // Site name for the Footer's copyright is seeded from the server meta
    // (Track #1682 A2), so the real brand paints before /api/config lands.
    const [siteName, setSiteName] = useState<string>(() => initialSiteMeta().siteName);
    const [siteLogo, setSiteLogo] = useState<string | undefined>(undefined);
    const [footer, setFooter] = useState({
        show: true,
        copyrightText: '© {year} {siteName}. All rights reserved.',
        creditText: ''
    });
    const [notifications, setNotifications] = useState<AlertType[]>([]);

    useEffect(() => {
        // Theme pack is site-wide; light/dark mode is per-browser (localStorage)
        const applyPublic = (data: Record<string, any>) => {
            setSiteName(data.siteName || 'MDWeb');
            setSiteLogo(data.siteLogo);
            setAuthModeCache(data.security?.authMode);
            if (data.footer) {
                setFooter({
                    show: data.footer.show !== false,
                    copyrightText:
                        typeof data.footer.copyrightText === 'string'
                            ? data.footer.copyrightText
                            : '© {year} {siteName}. All rights reserved.',
                    creditText: typeof data.footer.creditText === 'string' ? data.footer.creditText : ''
                });
            }
        };
        // One shared /config request for the whole cold load (Navbar/Home reuse it)
        getPublicConfig().then(data => {
            applyPublic(data);
            const appearance = data.appearance || {};
            applyTheme(data.currentTheme || 'dark', {
                mode: getEffectiveThemeMode(appearance.themeMode),
                crtEffects: appearance.crtEffects !== false,
                textGlow: appearance.textGlow !== false
            });
        }).catch(() => {
            /* public config optional at boot */
        });
        // Admin saves (siteConfig.refresh) push name/logo/footer here without a reload
        const offSite = siteConfig.subscribe(() => {
            getPublicConfig().then(applyPublic).catch(() => {});
        });
        // Session mode: refresh identity from cookie if localStorage is thin
        api.get('/me')
            .then(res => {
                if (res.data?.username) {
                    localStorage.setItem('username', res.data.username);
                    localStorage.setItem('role', res.data.role || 'contributor');
                    setUser({ username: res.data.username, role: res.data.role || 'contributor' });
                    if (res.data.authMode) setAuthModeCache(res.data.authMode);
                }
            })
            .catch(() => {
                /* not logged in */
            });
        return offSite;
    }, []);

    const [modal, setModal] = useState<{ isOpen: boolean; title: string; message: string; type: string; onConfirm: () => void }>({ isOpen: false, title: '', message: '', type: 'alert', onConfirm: () => {} });

    const showAlert = (message: string, title = '') => {
        const id = Date.now();
        setNotifications((prev: AlertType[]) => [...prev, { id, message, title }]);
    };

    const removeNotification = (id: number) => {
        setNotifications((prev: AlertType[]) => prev.filter(n => n.id !== id));
    };

    const showConfirm = (message: string, onConfirm: () => void, title = '') => {
        setModal({ isOpen: true, title, message, type: 'confirm', onConfirm: () => { onConfirm(); setModal((prev: any) => ({ ...prev, isOpen: false })); } });
    };

    return (
        <Router>
            <div className="min-h-screen bg-bg text-text">
                <Navbar user={user} setUser={setUser} />
                <main id="main" tabIndex={-1}>
                <Suspense fallback={<RouteFallback />}>
                <Routes>
                    <Route path="/" element={<Home />} />
                    <Route path="/post/:slug" element={<PostDetail />} />
                    <Route path="/login" element={
                        user ? <Navigate to="/admin" replace /> : <Login setUser={setUser} />
                    } />
                    <Route path="/admin" element={
                        user ? (
                            <Admin user={user} siteName={siteName} setSiteName={setSiteName} siteLogo={siteLogo} setSiteLogo={setSiteLogo} showAlert={showAlert} showConfirm={showConfirm} />
                        ) : (
                            <Navigate to="/login" replace />
                        )
                    } />
                </Routes>
                </Suspense>
                </main>
                {footer.show && (footer.copyrightText || footer.creditText) && (
                    <footer
                        data-testid="site-footer"
                        className="site-footer p-8 text-center opacity-50 text-sm mt-12 border-t border-secondary space-y-1"
                    >
                        {footer.copyrightText ? (
                            <p data-testid="footer-copyright">
                                {expandFooterPlaceholders(footer.copyrightText, siteName)}
                            </p>
                        ) : null}
                        {footer.creditText ? (
                            <p data-testid="footer-credit">{expandFooterPlaceholders(footer.creditText, siteName)}</p>
                        ) : null}
                        <p data-testid="footer-rss">
                            <a href="/rss.xml" type="application/rss+xml">
                                RSS feed
                            </a>
                        </p>
                    </footer>
                )}
            </div>
            <div className="fixed top-4 right-4 z-[100] pointer-events-none flex flex-col items-end">
                {notifications.map(n => <Notification key={n.id} {...n} onClose={removeNotification} />)}
            </div>
            <Modal
                isOpen={modal.isOpen}
                title={modal.title}
                message={modal.message}
                type={modal.type}
                onConfirm={modal.onConfirm}
                onCancel={() => setModal(prev => ({ ...prev, isOpen: false }))}
            />
        </Router>
    );
}


export default App;