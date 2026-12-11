import { useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Package,
  FolderTree,
  Building2,
  ArrowLeftRight,
  ClipboardList,
  FileBarChart2,
  Users,
  Boxes,
  LogOut,
  Menu,
  X,
  CheckCircle2,
  AlertCircle,
  Leaf,
  Search,
  Bell,
  BellRing,
  ChevronDown,
  AlertTriangle,
  PackageX,
  RefreshCw,
  KeyRound,
  FileSignature,
  XCircle,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiRequest, formatCurrency, setAuthToken } from './lib/api';
import type { ModuleKey, NotificationSummary, Producto, User, UserRole } from './types';
import { ContraloriaLogo } from './components/ContraloriaLogo';
import { AuthScreen } from './components/AuthScreen';
import {
  ChangePasswordModal,
  ForceChangePasswordScreen,
} from './components/ProfileModals';
import { DashboardView } from './components/DashboardView';
import { ProductosView } from './components/ProductosView';
import { CategoriasView } from './components/CategoriasView';
import { ProveedoresView } from './components/ProveedoresView';
import { MovimientosView, type MovimientosTab } from './components/MovimientosView';
import { PedidosView } from './components/PedidosView';
import { ReportesView } from './components/ReportesView';
import { UsuariosView } from './components/UsuariosView';

interface NavItem {
  key: ModuleKey;
  label: string;
  icon: typeof LayoutDashboard;
  group: 'Principal' | 'Catálogo' | 'Operaciones' | 'Análisis y Control';
  roles: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'Principal', roles: ['ADMIN', 'EMPLEADO'] },
  {
    key: 'productos',
    label: 'Productos',
    icon: Package,
    group: 'Catálogo',
    roles: ['ADMIN', 'EMPLEADO'],
  },
  { key: 'categorias', label: 'Categorías', icon: FolderTree, group: 'Catálogo', roles: ['ADMIN', 'EMPLEADO'] },
  { key: 'proveedores', label: 'Proveedores', icon: Building2, group: 'Catálogo', roles: ['ADMIN'] },
  {
    key: 'movimientos',
    label: 'Movimientos',
    icon: ArrowLeftRight,
    group: 'Operaciones',
    roles: ['ADMIN'],
  },
  {
    key: 'pedidos',
    label: 'Pedir ítems',
    icon: ClipboardList,
    group: 'Operaciones',
    roles: ['ADMIN', 'EMPLEADO'],
  },
  {
    key: 'reportes',
    label: 'Reportes',
    icon: FileBarChart2,
    group: 'Análisis y Control',
    roles: ['ADMIN', 'EMPLEADO'],
  },
  {
    key: 'usuarios',
    label: 'Usuarios y Servidores',
    icon: Users,
    group: 'Análisis y Control',
    roles: ['ADMIN'],
  },
];

const MODULE_TITLES: Record<ModuleKey, { title: string; breadcrumb: string }> = {
  dashboard: { title: 'Panel General de Inventario', breadcrumb: 'Principal / Dashboard' },
  productos: { title: 'Catálogo de Productos', breadcrumb: 'Catálogo / Productos' },
  categorias: { title: 'Categorías de Inventario', breadcrumb: 'Catálogo / Categorías' },
  proveedores: { title: 'Directorio de Proveedores', breadcrumb: 'Catálogo / Proveedores' },
  movimientos: { title: 'Movimientos de Bodega', breadcrumb: 'Operaciones / Movimientos' },
  entradas: { title: 'Movimientos de Bodega', breadcrumb: 'Operaciones / Entradas' },
  salidas: { title: 'Movimientos de Bodega', breadcrumb: 'Operaciones / Salidas' },
  pedidos: { title: 'Pedir ítems', breadcrumb: 'Operaciones / Pedir ítems' },
  reportes: { title: 'Centro de Reportes', breadcrumb: 'Análisis / Reportes' },
  usuarios: { title: 'Usuarios y Servidores', breadcrumb: 'Control / Usuarios' },
};

function formatRoleLabel(rol: UserRole): string {
  return rol === 'ADMIN' ? 'Administrador' : 'Empleado';
}

function playNotificationAlarmChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [880, 1174.66];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.12);
      gain.gain.setValueAtTime(0.001, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.24);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Browser autoplay policies may block sound before user interaction; visual alarm still displays
  }
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'US';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [activeModule, setActiveModule] = useState<ModuleKey>('dashboard');
  const [movTab, setMovTab] = useState<MovimientosTab>('historial');
  const [preselectProductId, setPreselectProductId] = useState<number | undefined>(undefined);
  const [productSearchFocus, setProductSearchFocus] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Top bar real interactive states: global search, notifications, profile menu
  const [topSearch, setTopSearch] = useState('');
  const [searchResults, setSearchResults] = useState<Producto[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);

  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationSummary | null>(null);
  const [loadingNotif, setLoadingNotif] = useState(false);
  const [pedidosRefreshSignal, setPedidosRefreshSignal] = useState(0);
  const [dismissedNotifSignature, setDismissedNotifSignature] = useState<string>('');

  const [profileOpen, setProfileOpen] = useState(false);
  const [sidebarProfileOpen, setSidebarProfileOpen] = useState(false);
  const [mobileProfileOpen, setMobileProfileOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);

  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const notifBoxRef = useRef<HTMLDivElement | null>(null);
  const profileBoxRef = useRef<HTMLDivElement | null>(null);
  const sidebarProfileRef = useRef<HTMLDivElement | null>(null);
  const announcedNotifIdsRef = useRef<Set<number>>(new Set());
  const lastNotifSigRef = useRef<string>('');

  async function refreshNotifications(silent = false) {
    if (!user || user.must_change_password === 1) return;
    if (!silent) setLoadingNotif(true);
    try {
      const data = await apiRequest<NotificationSummary>('/api/notifications');
      setNotifications(data);

      const unreadItems = (data.items || []).filter((it) => typeof it.notifId === 'number' && it.leida === false);
      let hasNewAlarm = false;
      for (const it of unreadItems) {
        if (it.notifId && !announcedNotifIdsRef.current.has(it.notifId)) {
          announcedNotifIdsRef.current.add(it.notifId);
          hasNewAlarm = true;
        }
      }

      const nextSig = `${data.total_alertas}|${data.unread_alertas ?? 0}|${unreadItems.map((i) => i.notifId).join(',')}`;
      if (lastNotifSigRef.current && lastNotifSigRef.current !== nextSig) {
        setPedidosRefreshSignal((prev) => prev + 1);
      }
      lastNotifSigRef.current = nextSig;

      if (hasNewAlarm) {
        setDismissedNotifSignature('');
        playNotificationAlarmChime();
      }
    } catch {
      // Non-blocking background refresh
    } finally {
      if (!silent) setLoadingNotif(false);
    }
  }

  async function markNotificationsRead(notifId?: number) {
    try {
      await apiRequest('/api/notifications/mark-read', {
        method: 'POST',
        body: JSON.stringify(notifId ? { notifId } : {}),
      });
      await refreshNotifications(true);
    } catch {
      // Ignore transient errors
    }
  }

  useEffect(() => {
    if (user && user.must_change_password !== 1) {
      refreshNotifications();
    } else {
      setNotifications(null);
      announcedNotifIdsRef.current.clear();
      lastNotifSigRef.current = '';
      setDismissedNotifSignature('');
    }
  }, [user, activeModule]);

  useEffect(() => {
    if (!user || user.must_change_password === 1) return;
    const poll = () => {
      if (document.visibilityState === 'visible') {
        void refreshNotifications(true);
      }
    };
    const interval = window.setInterval(poll, 8000);
    const handleFocus = () => {
      void refreshNotifications(true);
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [user]);

  // Live topbar search across /api/productos
  useEffect(() => {
    if (!user || user.must_change_password === 1) return;
    const term = topSearch.trim();
    if (term.length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<Producto[]>(`/api/productos?q=${encodeURIComponent(term)}`);
        if (!cancelled) {
          setSearchResults(res.slice(0, 7));
          setSearchOpen(true);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [topSearch, user]);

  // Outside click closes top bar popovers
  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (searchBoxRef.current && !searchBoxRef.current.contains(target)) setSearchOpen(false);
      if (notifBoxRef.current && !notifBoxRef.current.contains(target)) setNotifOpen(false);
      if (profileBoxRef.current && !profileBoxRef.current.contains(target)) setProfileOpen(false);
      if (sidebarProfileRef.current && !sidebarProfileRef.current.contains(target)) setSidebarProfileOpen(false);
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  function notify(type: 'success' | 'error', text: string) {
    setToast({ type, text });
    refreshNotifications();
    window.setTimeout(() => {
      setToast((current) => (current?.text === text ? null : current));
    }, 4500);
  }

  function handleAuthenticated(token: string, authedUser: User) {
    setAuthToken(token);
    setUser(authedUser);
    setActiveModule('dashboard');
  }

  function handleLogout() {
    setAuthToken(null);
    setUser(null);
    setActiveModule('dashboard');
    setMobileMenuOpen(false);
    setProfileOpen(false);
    setSidebarProfileOpen(false);
    setMobileProfileOpen(false);
    setChangePasswordOpen(false);
    setNotifOpen(false);
    setTopSearch('');
  }

  function handleNavigate(module: ModuleKey, productId?: number, initialMovTab?: MovimientosTab) {
    // Enforce client-side route alignment with RBAC
    if (
      user?.rol !== 'ADMIN' &&
      (module === 'movimientos' ||
        module === 'entradas' ||
        module === 'salidas' ||
        module === 'usuarios' ||
        module === 'proveedores')
    ) {
      return;
    }
    if (module === 'entradas') {
      setActiveModule('movimientos');
      setMovTab('entradas');
    } else if (module === 'salidas') {
      setActiveModule('movimientos');
      setMovTab('salidas');
    } else {
      setActiveModule(module);
      if (module === 'movimientos' && initialMovTab) {
        setMovTab(initialMovTab);
      }
    }
    setPreselectProductId(productId);
    setMobileMenuOpen(false);
    setNotifOpen(false);
    setSearchOpen(false);
    setProfileOpen(false);
    setSidebarProfileOpen(false);
    setMobileProfileOpen(false);
  }

  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  if (user.must_change_password === 1) {
    return (
      <ForceChangePasswordScreen
        user={user}
        onCompleted={(newToken, updatedUser) => {
          setAuthToken(newToken);
          setUser(updatedUser);
          setActiveModule('dashboard');
          notify('success', 'Contraseña personal actualizada correctamente.');
        }}
        onLogout={handleLogout}
      />
    );
  }

  const visibleNavItems = NAV_ITEMS.filter((item) => item.roles.includes(user.rol));
  const navGroups: Array<'Principal' | 'Catálogo' | 'Operaciones' | 'Análisis y Control'> = [
    'Principal',
    'Catálogo',
    'Operaciones',
    'Análisis y Control',
  ];
  const headerMeta = MODULE_TITLES[activeModule] || MODULE_TITLES.dashboard;

  return (
    <div className="min-h-screen bg-[#f4f6fa] flex">
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-[#0B1426] border-r border-slate-800/90 text-slate-200 z-40">
        <div className="px-4 py-3.5 flex items-center gap-3 border-b border-slate-800/80">
          <ContraloriaLogo size={40} />
          <div className="min-w-0">
            <span className="text-[13px] font-bold tracking-tight text-white block leading-snug">
              Contraloría General del Estado
            </span>
            <span className="text-[11px] text-emerald-400/90 font-medium block mt-0.5 truncate">
              Gestión de Inventarios
            </span>
          </div>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-5 overflow-y-auto">
          {navGroups.map((groupName) => {
            const groupItems = visibleNavItems.filter((item) => item.group === groupName);
            if (groupItems.length === 0) return null;
            return (
              <div key={groupName} className="space-y-1">
                <p className="px-3 text-[11px] font-semibold text-slate-400 tracking-wide mb-1.5">{groupName}</p>
                {groupItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeModule === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleNavigate(item.key)}
                      className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-blue-700/90 text-white shadow-sm ring-1 ring-emerald-400/30'
                          : 'text-slate-300 hover:bg-slate-800/75 hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-300' : 'text-slate-400'}`} />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.key === 'pedidos' && user.rol === 'ADMIN' && (notifications?.pedidos_pendientes ?? 0) > 0 && (
                        <span className="text-[11px] font-mono font-semibold text-emerald-300 tabular-nums">
                          {notifications?.pedidos_pendientes}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div ref={sidebarProfileRef} className="p-3 border-t border-slate-800/80 bg-[#08101F] relative">
          {sidebarProfileOpen && (
            <div className="absolute left-3 right-3 bottom-full mb-2 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden z-50 text-slate-800">
              <div className="p-1.5 space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setSidebarProfileOpen(false);
                    setChangePasswordOpen(true);
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg flex items-center gap-2 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5 text-blue-800" />
                  <span>Cambiar clave</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full px-3 py-2 text-left text-xs font-semibold text-red-700 hover:bg-red-50 rounded-lg flex items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Cerrar sesión</span>
                </button>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => setSidebarProfileOpen((prev) => !prev)}
            className="w-full flex items-center justify-between gap-2.5 p-2 rounded-lg hover:bg-slate-800/80 border border-slate-800 hover:border-slate-700 transition-colors text-left cursor-pointer"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-slate-800 border border-slate-700 text-emerald-400 flex items-center justify-center text-xs font-bold shrink-0">
                {getInitials(user.nombre_completo)}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">{user.nombre_completo}</p>
                <p className="text-[11px] text-slate-400 truncate">
                  {formatRoleLabel(user.rol)} · {user.username}
                </p>
              </div>
            </div>
            <ChevronDown
              className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${sidebarProfileOpen ? 'rotate-180' : ''}`}
            />
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-72 max-w-[82vw] bg-[#0B1426] text-slate-200 flex flex-col z-10 shadow-xl">
            <div className="px-4 py-3.5 flex items-center justify-between gap-2 border-b border-slate-800">
              <div className="flex items-center gap-2.5 min-w-0">
                <ContraloriaLogo size={36} />
                <div className="min-w-0">
                  <span className="text-xs font-bold text-white block leading-snug">
                    Contraloría General del Estado
                  </span>
                  <span className="text-[10px] text-emerald-400 block">Gestión de Inventarios</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Cerrar menú"
                className="p-1.5 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeModule === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => handleNavigate(item.key)}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                      active ? 'bg-blue-700 text-white' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="p-3 border-t border-slate-800 space-y-2">
              <button
                type="button"
                onClick={() => setMobileProfileOpen((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 p-2 rounded-lg hover:bg-slate-800 text-left cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{user.nombre_completo}</p>
                  <p className="text-xs text-slate-400 truncate">{formatRoleLabel(user.rol)}</p>
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${mobileProfileOpen ? 'rotate-180' : ''}`}
                />
              </button>
              {mobileProfileOpen && (
                <div className="space-y-1 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setMobileProfileOpen(false);
                      setChangePasswordOpen(true);
                    }}
                    className="w-full flex items-center gap-2 py-2 px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium rounded-lg cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Cambiar clave</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full flex items-center gap-2 py-2 px-3 bg-red-950/60 hover:bg-red-900/70 text-red-200 text-xs font-semibold rounded-lg cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Cerrar sesión</span>
                  </button>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Bar with Search, Real Notifications & User Profile */}
        <header className="h-16 bg-white border-b border-slate-200/90 px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-30 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menú"
              className="lg:hidden p-2 -ml-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-slate-500 hidden sm:block truncate">{headerMeta.breadcrumb}</p>
              <h1 className="text-sm sm:text-lg font-bold text-slate-900 truncate leading-tight">
                {headerMeta.title}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                setMobileSearchOpen((prev) => !prev);
                setNotifOpen(false);
                setProfileOpen(false);
              }}
              aria-label="Buscar productos"
              className="md:hidden p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg border border-slate-200/80 cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
            {/* Global Product Search Popover */}
            <div ref={searchBoxRef} className="relative hidden md:block w-64 lg:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={topSearch}
                onFocus={() => {
                  if (topSearch.trim().length >= 2) setSearchOpen(true);
                }}
                onChange={(e) => setTopSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && topSearch.trim()) {
                    setProductSearchFocus(topSearch.trim());
                    setActiveModule('productos');
                    setSearchOpen(false);
                  }
                }}
                placeholder="Buscar código, producto..."
                className="w-full pl-9 pr-8 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
              {topSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setTopSearch('');
                    setSearchResults([]);
                    setSearchOpen(false);
                  }}
                  aria-label="Limpiar búsqueda"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}

              {searchOpen && topSearch.trim().length >= 2 && (
                <div className="absolute right-0 mt-2 w-96 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden z-50">
                  <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-600">
                    <span>Resultados rápidos en catálogo</span>
                    {searching && <span className="text-blue-700">Buscando...</span>}
                  </div>
                  {searchResults.length === 0 ? (
                    <div className="p-4 text-xs text-slate-500 text-center">
                      {searching ? 'Consultando existencias...' : 'Sin coincidencias en productos.'}
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                      {searchResults.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setProductSearchFocus(p.codigo);
                            handleNavigate('productos', p.id);
                            setSearchOpen(false);
                          }}
                          className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 flex items-center justify-between gap-3 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">{p.nombre}</p>
                            <p className="text-[11px] text-slate-500 font-mono truncate">
                              {p.codigo} · {p.categoria_nombre}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="text-xs font-mono font-semibold text-slate-900 tabular-nums">
                              {formatCurrency(p.precio)}
                            </p>
                            <p
                              className={`text-[11px] font-mono tabular-nums ${
                                p.stock_actual === 0
                                  ? 'text-red-700'
                                  : p.stock_actual <= p.stock_minimo
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                              }`}
                            >
                              Stock: {p.stock_actual}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Real-Time Notifications Bell */}
            <div ref={notifBoxRef} className="relative">
              {(() => {
                const unreadCount = notifications?.unread_alertas ?? 0;
                const totalAlertas = notifications?.total_alertas ?? 0;
                const hasAlarm = unreadCount > 0;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setNotifOpen((prev) => !prev);
                      setProfileOpen(false);
                      if (!notifOpen) void refreshNotifications();
                    }}
                    aria-label="Notificaciones del sistema"
                    className={`relative p-2 rounded-lg border cursor-pointer transition-colors ${
                      hasAlarm
                        ? 'text-red-700 bg-red-50 border-red-300 hover:bg-red-100'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 border-slate-200/80'
                    }`}
                  >
                    {hasAlarm ? <BellRing className="w-4 h-4 animate-bounce" /> : <Bell className="w-4 h-4" />}
                    {totalAlertas > 0 && (
                      <>
                        {hasAlarm && (
                          <span className="animate-ping absolute -top-1.5 -right-1.5 h-[18px] w-[18px] rounded-full bg-red-500 opacity-75" />
                        )}
                        <span
                          className={`absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-white text-[10px] font-mono font-bold flex items-center justify-center tabular-nums ${
                            hasAlarm ? 'bg-red-600 shadow-sm' : 'bg-emerald-600'
                          }`}
                        >
                          {totalAlertas > 99 ? '99+' : totalAlertas}
                        </span>
                      </>
                    )}
                  </button>
                );
              })()}

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 max-w-[calc(100vw-1.5rem)] bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden z-50">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-slate-900">Centro de alertas</p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {user.rol === 'ADMIN'
                          ? `${notifications?.agotados ?? 0} agotados · ${notifications?.stock_bajo ?? 0} stock bajo · ${notifications?.pedidos_pendientes ?? 0} pedidos`
                          : `${notifications?.unread_alertas ?? 0} alerta(s) nueva(s) · ${notifications?.pedidos_pendientes ?? 0} pendiente(s)`}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(notifications?.unread_alertas ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => void markNotificationsRead()}
                          className="px-2 py-1 text-[11px] font-semibold text-blue-800 hover:bg-blue-50 rounded-md cursor-pointer whitespace-nowrap"
                        >
                          Marcar leídas
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void refreshNotifications()}
                        title="Actualizar alertas"
                        className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${loadingNotif ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </div>

                  {!notifications || notifications.items.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      Sin alertas pendientes en este momento.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                      {notifications.items.map((item) => {
                        const isUnread = Boolean(item.notifId) && item.leida === false;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              if (item.notifId && isUnread) {
                                void markNotificationsRead(item.notifId);
                              }
                              handleNavigate(
                                item.targetModule,
                                item.productId,
                                item.targetModule === 'movimientos' ? 'entradas' : undefined
                              );
                            }}
                            className={`w-full px-4 py-3 text-left hover:bg-slate-50 flex items-start gap-3 cursor-pointer ${
                              isUnread
                                ? item.tipo === 'PEDIDO_RECHAZADO'
                                  ? 'bg-red-50/70'
                                  : 'bg-emerald-50/70'
                                : ''
                            }`}
                          >
                            <div
                              className={`p-1.5 rounded-lg shrink-0 mt-0.5 ${
                                item.tipo === 'STOCK_AGOTADO' || item.tipo === 'PEDIDO_RECHAZADO'
                                  ? 'bg-red-100 text-red-700'
                                  : item.tipo === 'STOCK_BAJO'
                                    ? 'bg-amber-100 text-amber-700'
                                    : item.tipo === 'ENTREGA_FIRMADA'
                                      ? 'bg-blue-100 text-blue-700'
                                      : 'bg-emerald-100 text-emerald-700'
                              }`}
                            >
                              {item.tipo === 'STOCK_AGOTADO' ? (
                                <PackageX className="w-3.5 h-3.5" />
                              ) : item.tipo === 'STOCK_BAJO' ? (
                                <AlertTriangle className="w-3.5 h-3.5" />
                              ) : item.tipo === 'ENTREGA_FIRMADA' ? (
                                <FileSignature className="w-3.5 h-3.5" />
                              ) : item.tipo === 'PEDIDO_DESPACHADO' ? (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              ) : item.tipo === 'PEDIDO_RECHAZADO' ? (
                                <XCircle className="w-3.5 h-3.5" />
                              ) : (
                                <ClipboardList className="w-3.5 h-3.5" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-semibold text-slate-900 truncate">{item.titulo}</p>
                                {isUnread && (
                                  <span className="shrink-0 px-1.5 py-0.5 rounded bg-red-600 text-white text-[9px] font-bold uppercase tracking-wide">
                                    Nueva
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 mt-0.5">{item.detalle}</p>
                              {item.creadoEn && (
                                <p className="text-[10px] text-slate-400 mt-1 font-mono">{item.creadoEn}</p>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* User Profile Dropdown */}
            <div ref={profileBoxRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((prev) => !prev);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2.5 pl-1.5 pr-2.5 py-1 rounded-lg border border-slate-200/80 hover:bg-slate-50 cursor-pointer"
              >
                <div className="w-7 h-7 rounded-md bg-[#0B1426] text-emerald-400 flex items-center justify-center text-[11px] font-bold shrink-0">
                  {getInitials(user.nombre_completo)}
                </div>
                <div className="hidden sm:block text-left max-w-[160px]">
                  <p className="text-xs font-semibold text-slate-900 truncate leading-tight">
                    {user.nombre_completo}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate leading-tight">{formatRoleLabel(user.rol)}</p>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-1.5rem)] bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden z-50">
                  <div className="px-4 py-3.5 bg-slate-50 border-b border-slate-200">
                    <p className="text-sm font-bold text-slate-900 truncate">{user.nombre_completo}</p>
                    <p className="text-xs text-slate-500 truncate">{user.email}</p>
                    <p className="text-[11px] font-medium text-emerald-700 mt-1">
                      Rol: {formatRoleLabel(user.rol)}
                      {user.unidad ? ` · ${user.unidad}` : ''}
                    </p>
                    {user.cargo && <p className="text-[11px] text-slate-500 mt-0.5 truncate">{user.cargo}</p>}
                  </div>
                  <div className="p-2 space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        setChangePasswordOpen(true);
                      }}
                      className="w-full px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg flex items-center gap-2 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-blue-800" />
                      <span>Cambiar clave</span>
                    </button>
                    {user.rol === 'ADMIN' && (
                      <button
                        type="button"
                        onClick={() => handleNavigate('usuarios')}
                        className="w-full px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg flex items-center gap-2 cursor-pointer"
                      >
                        <Users className="w-3.5 h-3.5 text-slate-500" />
                        <span>Gestionar usuarios y servidores</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="w-full px-3 py-2 text-left text-xs font-semibold text-red-700 hover:bg-red-50 rounded-lg flex items-center gap-2 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Cerrar sesión</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {mobileSearchOpen && (
          <div className="md:hidden bg-white border-b border-slate-200 px-3 py-2.5 sticky top-16 z-20">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={topSearch}
                onChange={(e) => setTopSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && topSearch.trim()) {
                    setProductSearchFocus(topSearch.trim());
                    setActiveModule('productos');
                    setMobileSearchOpen(false);
                  }
                }}
                placeholder="Buscar código, producto..."
                className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
              {topSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setTopSearch('');
                    setSearchResults([]);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {topSearch.trim().length >= 2 && searchResults.length > 0 && (
              <div className="mt-2 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-60 overflow-y-auto">
                {searchResults.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setProductSearchFocus(p.codigo);
                      handleNavigate('productos', p.id);
                      setMobileSearchOpen(false);
                    }}
                    className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">{p.nombre}</p>
                      <p className="text-[11px] text-slate-500 font-mono truncate">{p.codigo}</p>
                    </div>
                    <span className="text-[11px] font-mono font-semibold text-slate-700 shrink-0">
                      Stock: {p.stock_actual}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Main Viewport */}
        <main className="flex-1 p-3 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          <AnimatePresence>
            {toast && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.16 }}
                role="status"
                className={`mb-5 px-4 py-3 rounded-xl border text-sm flex items-center justify-between gap-3 shadow-sm ${
                  toast.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-red-50 border-red-200 text-red-950'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  {toast.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
                  )}
                  <span className="font-medium">{toast.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setToast(null)}
                  aria-label="Cerrar notificación"
                  className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {activeModule === 'dashboard' && <DashboardView userRole={user.rol} onNavigate={handleNavigate} />}
          {activeModule === 'productos' && (
            <ProductosView
              userRole={user.rol}
              initialQuery={productSearchFocus}
              onClearInitialQuery={() => setProductSearchFocus('')}
              onNotify={notify}
            />
          )}
          {activeModule === 'categorias' && <CategoriasView userRole={user.rol} onNotify={notify} />}
          {activeModule === 'proveedores' && user.rol === 'ADMIN' && (
            <ProveedoresView userRole={user.rol} onNotify={notify} />
          )}
          {activeModule === 'movimientos' && user.rol === 'ADMIN' && (
            <MovimientosView
              currentUserName={user.nombre_completo}
              activeTab={movTab}
              onTabChange={setMovTab}
              preselectedProductId={preselectProductId}
              onClearPreselect={() => setPreselectProductId(undefined)}
              onNotify={notify}
            />
          )}
          {activeModule === 'pedidos' && (
            <PedidosView currentUser={user} onNotify={notify} refreshSignal={pedidosRefreshSignal} />
          )}
          {activeModule === 'reportes' && (
            <ReportesView
              key={user.id}
              currentUserId={user.id}
              currentUserName={user.nombre_completo}
              currentUsername={user.username}
              userRole={user.rol}
              onNotify={notify}
            />
          )}
          {activeModule === 'usuarios' && user.rol === 'ADMIN' && (
            <UsuariosView currentUser={user} onNotify={notify} />
          )}

          <footer className="mt-10 pt-5 border-t border-slate-200/80 flex items-start sm:items-center gap-2.5 text-xs text-slate-500">
            <Leaf className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5 sm:mt-0" />
            <span>
              Por favor, considere la política de austeridad y de restricción del gasto institucional así como su
              responsabilidad ambiental antes de imprimir un correo electrónico o documento.
            </span>
          </footer>
        </main>
      </div>

      {/* Live Unread Pedido Alarm Banner (Employee auto-alert when Admin signs/approves/rejects) */}
      <AnimatePresence>
        {(() => {
          const unreadItems = (notifications?.items ?? []).filter(
            (it) => typeof it.notifId === 'number' && it.leida === false
          );
          if (unreadItems.length === 0) return null;
          const sig = unreadItems.map((i) => i.notifId).join(',');
          if (dismissedNotifSignature === sig) return null;
          const latest = unreadItems[0];
          const isRejected = latest.tipo === 'PEDIDO_RECHAZADO';
          const isSignedOnly = latest.tipo === 'ENTREGA_FIRMADA';
          return (
            <motion.div
              key={sig}
              initial={{ opacity: 0, y: -16, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -16, scale: 0.97 }}
              transition={{ duration: 0.2 }}
              role="alert"
              aria-live="assertive"
              className={`fixed top-20 right-4 left-4 sm:left-auto sm:w-[400px] z-50 bg-white rounded-2xl shadow-2xl border-2 p-4 ${
                isRejected
                  ? 'border-red-500'
                  : isSignedOnly
                    ? 'border-blue-600'
                    : 'border-emerald-600'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`p-2 rounded-xl shrink-0 ${
                    isRejected
                      ? 'bg-red-100 text-red-700'
                      : isSignedOnly
                        ? 'bg-blue-100 text-blue-700'
                        : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  <BellRing className="w-5 h-5 animate-pulse" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[11px] font-bold uppercase tracking-wider ${
                        isRejected
                          ? 'text-red-700'
                          : isSignedOnly
                            ? 'text-blue-800'
                            : 'text-emerald-800'
                      }`}
                    >
                      {isRejected
                        ? 'Alerta de Pedido Rechazado'
                        : isSignedOnly
                          ? 'Alerta · Entrega Firmada'
                          : 'Alerta · Pedido Aprobado y Egresado'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setDismissedNotifSignature(sig)}
                      aria-label="Ocultar aviso temporalmente"
                      className="p-1 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <p className="text-sm font-bold text-slate-900 mt-1">{latest.titulo}</p>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{latest.detalle}</p>
                  {unreadItems.length > 1 && (
                    <p className="text-[11px] font-semibold text-slate-500 mt-1">
                      +{unreadItems.length - 1} notificación(es) nueva(s) en la campana.
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void markNotificationsRead();
                        handleNavigate('pedidos');
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer ${
                        isRejected
                          ? 'bg-red-700 hover:bg-red-800'
                          : isSignedOnly
                            ? 'bg-blue-800 hover:bg-blue-900'
                            : 'bg-emerald-700 hover:bg-emerald-800'
                      }`}
                    >
                      Ver pedido
                    </button>
                    <button
                      type="button"
                      onClick={() => void markNotificationsRead()}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 cursor-pointer"
                    >
                      Entendido
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          );
        })()}
      </AnimatePresence>

      {changePasswordOpen && (
        <ChangePasswordModal
          onClose={() => setChangePasswordOpen(false)}
          onSuccess={(newToken, updatedUser) => {
            setAuthToken(newToken);
            setUser(updatedUser);
            setChangePasswordOpen(false);
            notify('success', 'Contraseña actualizada correctamente.');
          }}
        />
      )}
    </div>
  );
}
