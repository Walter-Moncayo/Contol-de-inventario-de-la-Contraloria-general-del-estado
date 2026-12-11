import { useEffect, useState } from 'react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
} from 'recharts';
import {
  ArrowDownToLine,
  AlertTriangle,
  PackageCheck,
  PackageX,
  RefreshCw,
  Boxes,
  Layers,
  ClipboardList,
  DollarSign,
  TrendingUp,
} from 'lucide-react';
import { apiRequest, formatCurrency } from '../lib/api';
import type { DashboardData, ModuleKey, UserRole } from '../types';
import type { MovimientosTab } from './MovimientosView';

interface DashboardViewProps {
  userRole: UserRole;
  onNavigate: (module: ModuleKey, preselectProductId?: number, initialMovTab?: MovimientosTab) => void;
}

const CATEGORY_COLORS = ['#1E3A8A', '#15803D', '#0F766E', '#334155', '#2563EB', '#16A34A'];

export function DashboardView({ userRole, onNavigate }: DashboardViewProps) {
  const isAdmin = userRole === 'ADMIN';
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadDashboard() {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<DashboardData>('/api/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el dashboard.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDashboard();
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-28 bg-slate-200/70 rounded-xl animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-76 bg-white border border-slate-200 rounded-xl animate-pulse" />
          <div className="h-76 bg-white border border-slate-200 rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-4 sm:p-6 text-sm text-red-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <span>{error || 'Error inesperado cargando estadísticas.'}</span>
        <button
          type="button"
          onClick={loadDashboard}
          className="px-4 py-2 bg-[#0B1426] text-white rounded-lg text-xs font-medium cursor-pointer"
        >
          Reintentar
        </button>
      </div>
    );
  }

  const { kpis, stockPorCategoria, movimientosRecientesPorFecha, topProductosEgresados, alertas } = data;

  const movimientosTendencia = movimientosRecientesPorFecha.map((m) => ({
    ...m,
    total: (m.entradas || 0) + (m.salidas || 0),
  }));

  const categoriaDistData = stockPorCategoria
    .filter((c) => c.cantidad_productos > 0 || c.unidades > 0)
    .map((c, idx) => ({
      name: c.categoria,
      value: c.cantidad_productos,
      unidades: c.unidades,
      color: CATEGORY_COLORS[idx % CATEGORY_COLORS.length],
    }));

  return (
    <div className="space-y-6">
      {/* Executive Banner */}
      <div className="bg-[#0B1426] text-white rounded-xl p-4 sm:px-6 sm:py-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4 shadow-sm">
        <div>
          <p className="text-xs font-medium text-emerald-400">Resumen Ejecutivo de Inventario</p>
          <h2 className="text-xl font-bold tracking-tight mt-0.5">
            Control operativo ·{' '}
            <span className="font-mono tabular-nums text-emerald-300">{formatCurrency(kpis.valor_inventario)}</span> en
            existencias
          </h2>
          <p className="text-xs text-slate-300 mt-1 tabular-nums">
            {kpis.unidades_totales} unidades totales distribuidas en {kpis.total_productos} productos y{' '}
            {kpis.total_categorias} categorías{isAdmin ? ` · ${kpis.total_proveedores} proveedor(es) registrado(s).` : '.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={loadDashboard}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white/10 hover:bg-white/20 text-white border border-white/15 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Actualizar</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('pedidos')}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-white/10 hover:bg-white/20 text-white border border-white/15 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>Pedir ítems</span>
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => onNavigate('movimientos', undefined, 'entradas')}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg cursor-pointer whitespace-nowrap"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" />
              <span>Registrar movimiento</span>
            </button>
          )}
        </div>
      </div>

      {/* 6 Required KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Total productos</p>
            <div className="p-2 rounded-lg bg-slate-100 text-slate-700">
              <Boxes className="w-4 h-4" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-slate-900 tabular-nums">{kpis.total_productos}</p>
          <p className="mt-1 text-[11px] text-slate-500 tabular-nums">{kpis.unidades_totales} unidades</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Disponibles</p>
            <div className="p-2 rounded-lg bg-emerald-50 text-emerald-700">
              <PackageCheck className="w-4 h-4" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-emerald-700 tabular-nums">{kpis.disponibles}</p>
          <p className="mt-1 text-[11px] text-slate-500">Sobre stock mínimo</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Stock bajo</p>
            <div className="p-2 rounded-lg bg-amber-50 text-amber-700">
              <AlertTriangle className="w-4 h-4" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-amber-700 tabular-nums">{kpis.stock_bajo}</p>
          <p className="mt-1 text-[11px] text-slate-500">Requieren reposición</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Agotados</p>
            <div className="p-2 rounded-lg bg-red-50 text-red-700">
              <PackageX className="w-4 h-4" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-red-700 tabular-nums">{kpis.agotados}</p>
          <p className="mt-1 text-[11px] text-slate-500">Sin existencia</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Total categorías</p>
            <div className="p-2 rounded-lg bg-blue-50 text-blue-800">
              <Layers className="w-4 h-4" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-slate-900 tabular-nums">{kpis.total_categorias}</p>
          <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {isAdmin ? `${kpis.total_proveedores} proveedor(es)` : 'Líneas registradas'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Valor inventario</p>
            <div className="p-2 rounded-lg bg-emerald-50 text-emerald-700">
              <DollarSign className="w-4 h-4" />
            </div>
          </div>
          <p className="mt-3 text-xl font-bold text-slate-900 font-mono tabular-nums truncate">
            {formatCurrency(kpis.valor_inventario)}
          </p>
          <p className="mt-1 text-[11px] text-emerald-700 font-medium">Valorización contable</p>
        </div>
      </div>

      {/* 4 Modern Analytics Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 1: Top Dispatched / Sold Products */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Productos más vendidos / egresados</h2>
              <p className="text-xs text-slate-500 mt-0.5">Mayor rotación acumulada por salidas de bodega</p>
            </div>
            <div className="p-2 rounded-lg bg-emerald-50 text-emerald-700">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>

          {topProductosEgresados.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-500">
              Aún no existen egresos registrados para calcular rotación.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={topProductosEgresados}
                  layout="vertical"
                  margin={{ top: 4, right: 18, left: 10, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <YAxis
                    type="category"
                    dataKey="nombre"
                    width={112}
                    tick={{ fontSize: 11, fill: '#334155' }}
                    tickFormatter={(v: string) => (v.length > 16 ? `${v.slice(0, 16)}…` : v)}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0B1426',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#FFFFFF',
                      fontSize: '12px',
                    }}
                  />
                  <Bar
                    dataKey="unidades_egresadas"
                    name="Unidades egresadas"
                    fill="#16A34A"
                    radius={[0, 4, 4, 0]}
                    maxBarSize={22}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Chart 2: Inventory Movements Trend */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-slate-900">Movimientos de inventario</h2>
            <p className="text-xs text-slate-500 mt-0.5">Flujo total de unidades movilizadas por fecha</p>
          </div>

          {movimientosTendencia.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-500">
              Aún no hay movimientos registrados.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={movimientosTendencia} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
                  <defs>
                    <linearGradient id="movGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#1E3A8A" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#16A34A" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="fecha" tick={{ fontSize: 11, fill: '#475569' }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} tickLine={false} axisLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0B1426',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#FFFFFF',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="total"
                    name="Unidades movilizadas"
                    stroke="#1E3A8A"
                    strokeWidth={2.2}
                    fillOpacity={1}
                    fill="url(#movGradient)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Chart 3: Entradas vs Salidas */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-slate-900">Entradas y salidas</h2>
            <p className="text-xs text-slate-500 mt-0.5">Comparativo de ingresos y egresos por fecha</p>
          </div>

          {movimientosRecientesPorFecha.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-500">
              Sin historial de entradas o salidas todavía.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={movimientosRecientesPorFecha} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="fecha" tick={{ fontSize: 11, fill: '#475569' }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} tickLine={false} axisLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0B1426',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#FFFFFF',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar dataKey="entradas" name="Entradas" fill="#16A34A" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="salidas" name="Salidas" fill="#1E3A8A" radius={[4, 4, 0, 0]} maxBarSize={28} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Chart 4: Distribución de productos por categoría */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-slate-900">Distribución de productos por categoría</h2>
            <p className="text-xs text-slate-500 mt-0.5">Participación del catálogo activo por línea</p>
          </div>

          {categoriaDistData.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-500">
              No hay categorías registradas todavía.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={categoriaDistData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="45%"
                    innerRadius={52}
                    outerRadius={82}
                    paddingAngle={3}
                  >
                    {categoriaDistData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0B1426',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#FFFFFF',
                      fontSize: '12px',
                    }}
                    formatter={(val: unknown, _name: unknown, props: { payload?: { unidades?: number } }) => [
                      `${val} productos (${props?.payload?.unidades ?? 0} unid.)`,
                      'Total',
                    ]}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Replenishment Alerts Table (ADMIN only) */}
      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Alertas prioritarias de reposición</h2>
              <p className="text-xs text-slate-500 mt-0.5">Productos agotados o iguales/inferiores al stock mínimo</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reportes')}
              className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 whitespace-nowrap cursor-pointer"
            >
              Ver reportes completos
            </button>
          </div>

          {alertas.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Todos los productos mantienen existencias por encima del mínimo configurado.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Código</th>
                    <th className="py-3 px-4">Producto</th>
                    <th className="py-3 px-4">Categoría</th>
                    <th className="py-3 px-4 text-right">Existencia / Mín.</th>
                    <th className="py-3 px-4">Estado</th>
                    <th className="py-3 px-4 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {alertas.map((item) => {
                    const isAgotado = item.stock_actual === 0;
                    return (
                      <tr key={item.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {item.codigo}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-900">{item.nombre}</td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">{item.categoria_nombre}</td>
                        <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-slate-800">
                          {item.stock_actual} / {item.stock_minimo}
                        </td>
                        <td className="py-2.5 px-4 text-xs font-semibold whitespace-nowrap">
                          {isAgotado ? (
                            <span className="text-red-700 inline-flex items-center gap-1">
                              <PackageX className="w-3.5 h-3.5" />
                              <span>Agotado</span>
                            </span>
                          ) : (
                            <span className="text-amber-700 inline-flex items-center gap-1">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Stock bajo</span>
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onNavigate('movimientos', item.id, 'entradas')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors cursor-pointer"
                          >
                            <ArrowDownToLine className="w-3.5 h-3.5" />
                            <span>Reponer</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
