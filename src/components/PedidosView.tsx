import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  ClipboardList,
  Download,
  Eye,
  FileCheck2,
  FileSignature,
  FileText,
  History,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { apiDownload, apiFetchBytes, apiRequest, downloadBytesAsFile } from '../lib/api';
import { extractMedida, generateEgresoPdfFromSalidas } from '../lib/exportEgresoPdf';
import { buildSolicitudPdfBytes } from '../lib/exportSolicitudPdf';
import { PdfCanvasViewer } from './PdfCanvasViewer';
import type {
  Pedido,
  PedidoAuditoriaEvent,
  Producto,
  Salida,
  User,
  VerifyFirmaResponse,
} from '../types';

interface PedidosViewProps {
  currentUser: User;
  onNotify: (type: 'success' | 'error', text: string) => void;
  refreshSignal?: number;
}

interface DraftPedidoItem {
  producto_id: number;
  codigo: string;
  nombre: string;
  descripcion: string;
  medida: string;
  stock_actual: number;
  precio: number;
  categoria_nombre: string;
  cantidad: number;
}

interface SignatureMetadata {
  titular: string;
  emisor: string;
  serie: string;
  validaDesde: string;
  validaHasta: string;
  huellaCertSha256: string;
  firmadoEn: string;
  algoritmo?: string;
}

interface SignedSubmissionState {
  firmaToken: string;
  requestNonce: string;
  pdfSha256: string;
  p12Filename: string;
  metadata: SignatureMetadata;
}

interface PendingP12Selection {
  source: 'upload';
  filename: string;
  size?: number;
  base64?: string;
}

const MAX_P12_BYTES = 5 * 1024 * 1024;

function isAllowedP12File(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith('.p12') || lower.endsWith('.pfx');
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function generateRequestNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function PedidosView({ currentUser, onNotify, refreshSignal = 0 }: PedidosViewProps) {
  const canDispatch = currentUser.rol === 'ADMIN';
  const autoIdentityLabel = currentUser.unidad
    ? `${currentUser.nombre_completo} (${currentUser.username}) - ${currentUser.unidad}`
    : `${currentUser.nombre_completo} (${currentUser.username})`;

  const [productos, setProductos] = useState<Producto[]>([]);
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Filters for tray
  const [query, setQuery] = useState('');
  const [estadoFilter, setEstadoFilter] = useState('TODOS');

  // Creation form state
  const [direccionProvincial, setDireccionProvincial] = useState('DIRECCIÓN PROVINCIAL DE LOS RÍOS');
  const [solicitudNumero, setSolicitudNumero] = useState('');
  const [fechaSolicitud, setFechaSolicitud] = useState(() => new Date().toISOString().slice(0, 10));
  const [observacion, setObservacion] = useState('');

  // Searchable product picker + multi-item cart
  const [productSearch, setProductSearch] = useState('');
  const [selectedProdId, setSelectedProdId] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [draftItems, setDraftItems] = useState<DraftPedidoItem[]>([]);
  const [qtyInputs, setQtyInputs] = useState<Record<number, string>>({});

  // Two-step confirmation & PKCS#12 / FirmaEC signing state
  const [pdfConfirmed, setPdfConfirmed] = useState(false);
  const [autoSendAfterSign, setAutoSendAfterSign] = useState(true);
  const [requestNonce, setRequestNonce] = useState<string>(() => generateRequestNonce());
  const [signedPdfBytes, setSignedPdfBytes] = useState<Uint8Array | null>(null);
  const [signedState, setSignedState] = useState<SignedSubmissionState | null>(null);

  const p12InputRef = useRef<HTMLInputElement | null>(null);
  const firmaEcInputRef = useRef<HTMLInputElement | null>(null);
  const [validatingFirmaEc, setValidatingFirmaEc] = useState(false);
  const [pendingP12, setPendingP12] = useState<PendingP12Selection | null>(null);
  const [p12Password, setP12Password] = useState('');
  const [validatingP12Structure, setValidatingP12Structure] = useState(false);
  const [p12StructureError, setP12StructureError] = useState<string | null>(null);
  const [verifyingP12Cert, setVerifyingP12Cert] = useState(false);
  const [verifiedCertMeta, setVerifiedCertMeta] = useState<SignatureMetadata | null>(null);
  const [p12ModalError, setP12ModalError] = useState<string | null>(null);
  const [signingInProgress, setSigningInProgress] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);

  // Admin "Entregué Conforme" second-signature modal state
  const adminP12InputRef = useRef<HTMLInputElement | null>(null);
  const adminFirmaEcInputRef = useRef<HTMLInputElement | null>(null);
  const [adminSignTarget, setAdminSignTarget] = useState<Pedido | null>(null);
  const [adminPendingP12, setAdminPendingP12] = useState<PendingP12Selection | null>(null);
  const [adminP12Password, setAdminP12Password] = useState('');
  const [adminSignError, setAdminSignError] = useState<string | null>(null);
  const [adminSigning, setAdminSigning] = useState(false);

  useEffect(() => {
    return () => {
      setPendingP12(null);
      setP12Password('');
      setAdminPendingP12(null);
      setAdminP12Password('');
    };
  }, []);

  // Modals for saved signed PDF, verification & audit trail
  const [previewModalPedido, setPreviewModalPedido] = useState<Pedido | null>(null);
  const [previewModalMode, setPreviewModalMode] = useState<'recibi' | 'completa'>('completa');
  const [previewModalBytes, setPreviewModalBytes] = useState<Uint8Array | null>(null);
  const [loadingModalPdf, setLoadingModalPdf] = useState(false);

  const [verifyTarget, setVerifyTarget] = useState<Pedido | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyFirmaResponse | null>(null);
  const [verifyingFirma, setVerifyingFirma] = useState(false);

  const [auditTarget, setAuditTarget] = useState<Pedido | null>(null);
  const [auditEvents, setAuditEvents] = useState<PedidoAuditoriaEvent[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Dispatch / Rejection state
  const [processingId, setProcessingId] = useState<number | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Pedido | null>(null);
  const [motivoRechazo, setMotivoRechazo] = useState('');
  const [rejecting, setRejecting] = useState(false);

  const isSigned = Boolean(signedState);
  const effectiveRequirente = autoIdentityLabel;
  const effectiveRecibeNombre = currentUser.nombre_completo;

  const solicitudYear = /^\d{4}/.test(fechaSolicitud)
    ? fechaSolicitud.slice(0, 4)
    : String(new Date().getFullYear());

  async function fetchNextSolicitudNumero(targetFecha: string) {
    try {
      const res = await apiRequest<{ solicitud_numero: string }>(
        `/api/pedidos/siguiente-solicitud?fecha=${encodeURIComponent(targetFecha)}`
      );
      setSolicitudNumero(res.solicitud_numero);
    } catch {
      // Keep existing value if request fails
    }
  }

  async function fetchData() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (estadoFilter !== 'TODOS') params.set('estado', estadoFilter);

      const [prods, peds, nextSol] = await Promise.all([
        apiRequest<Producto[]>('/api/productos'),
        apiRequest<Pedido[]>(`/api/pedidos?${params.toString()}`),
        apiRequest<{ solicitud_numero: string }>(
          `/api/pedidos/siguiente-solicitud?fecha=${encodeURIComponent(fechaSolicitud)}`
        ),
      ]);
      setProductos(prods);
      setPedidos(peds);
      setSolicitudNumero(nextSol.solicitud_numero);

      if (!selectedProdId) {
        const firstAvail = prods.find((p) => p.stock_actual > 0);
        if (firstAvail) setSelectedProdId(String(firstAvail.id));
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar los pedidos.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchData();
  }, [estadoFilter]);

  useEffect(() => {
    if (refreshSignal > 0) {
      fetchData();
    }
  }, [refreshSignal]);

  useEffect(() => {
    void fetchNextSolicitudNumero(fechaSolicitud);
  }, [solicitudYear]);

  // Available filtered products for searchable picker
  const availableProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return productos.filter((p) => {
      if (p.stock_actual <= 0) return false;
      if (!q) return true;
      return (
        p.nombre.toLowerCase().includes(q) ||
        p.codigo.toLowerCase().includes(q) ||
        p.categoria_nombre.toLowerCase().includes(q)
      );
    });
  }, [productos, productSearch]);

  useEffect(() => {
    if (availableProducts.length > 0 && !availableProducts.some((p) => String(p.id) === selectedProdId)) {
      setSelectedProdId(String(availableProducts[0].id));
    }
  }, [availableProducts, selectedProdId]);

  // Live PDF bytes regenerated automatically as user modifies form or items
  const draftPdfBytes = useMemo(() => {
    return buildSolicitudPdfBytes({
      direccionProvincial: direccionProvincial.trim() || 'DIRECCIÓN PROVINCIAL DE LOS RÍOS',
      requirente: effectiveRequirente.trim(),
      recibeNombre: effectiveRecibeNombre,
      solicitudNumero: solicitudNumero.trim(),
      fechaSolicitud,
      observaciones: observacion.trim(),
      items: draftItems.map((it) => ({
        codigo: it.codigo,
        articulo: it.nombre,
        descripcion: it.descripcion,
        medida: it.medida,
        cantidad: it.cantidad,
      })),
      estadoFirma: signedState ? 'FIRMADA' : 'PENDIENTE',
    });
  }, [
    direccionProvincial,
    effectiveRequirente,
    effectiveRecibeNombre,
    solicitudNumero,
    fechaSolicitud,
    observacion,
    draftItems,
    signedState,
  ]);

  function closeP12Modal() {
    setShowPasswordModal(false);
    setPendingP12(null);
    setP12Password('');
    setVerifiedCertMeta(null);
    setP12ModalError(null);
    if (p12InputRef.current) p12InputRef.current.value = '';
  }

  function clearSignatureState(keepConfirmed = false) {
    if (!keepConfirmed) setPdfConfirmed(false);
    setSignedPdfBytes(null);
    setSignedState(null);
    setPendingP12(null);
    setP12Password('');
    setVerifiedCertMeta(null);
    setP12StructureError(null);
    setP12ModalError(null);
    setRequestNonce(generateRequestNonce());
    if (p12InputRef.current) p12InputRef.current.value = '';
    if (firmaEcInputRef.current) firmaEcInputRef.current.value = '';
  }

  function invalidateSignatureOnChange() {
    if (!signedState && !pdfConfirmed) return;
    const hadSignature = Boolean(signedState);
    clearSignatureState(false);
    if (hadSignature) {
      onNotify(
        'error',
        'Se modificó el contenido del pedido. La firma anterior fue invalidada; confirma el PDF y vuelve a firmar.'
      );
    }
  }

  function handleAddItem() {
    const prodId = Number(selectedProdId);
    const qty = Number(itemQty);
    const prod = productos.find((p) => p.id === prodId);

    if (!prod) {
      onNotify('error', 'Selecciona un artículo del catálogo.');
      return;
    }
    if (!Number.isInteger(qty) || qty <= 0) {
      onNotify('error', 'Ingresa una cantidad entera mayor a 0.');
      return;
    }

    const existing = draftItems.find((i) => i.producto_id === prodId);
    const newTotalQty = (existing?.cantidad ?? 0) + qty;
    if (newTotalQty > prod.stock_actual) {
      onNotify(
        'error',
        `Stock insuficiente para "${prod.nombre}". Disponible actual: ${prod.stock_actual} unidad(es).`
      );
      return;
    }

    invalidateSignatureOnChange();

    setDraftItems((prev) => {
      if (existing) {
        return prev.map((it) => (it.producto_id === prodId ? { ...it, cantidad: newTotalQty } : it));
      }
      return [
        ...prev,
        {
          producto_id: prod.id,
          codigo: prod.codigo,
          nombre: prod.nombre,
          descripcion: prod.descripcion || '',
          medida: extractMedida(prod.descripcion),
          stock_actual: prod.stock_actual,
          precio: prod.precio,
          categoria_nombre: prod.categoria_nombre,
          cantidad: qty,
        },
      ];
    });
    setQtyInputs((prev) => ({ ...prev, [prodId]: String(newTotalQty) }));
    setItemQty('1');
  }

  function handleUpdateDraftQty(productoId: number, value: string) {
    const item = draftItems.find((it) => it.producto_id === productoId);
    if (!item) return;

    if (value.trim() === '') {
      setQtyInputs((prev) => ({ ...prev, [productoId]: '' }));
      return;
    }

    const parsed = Math.floor(Number(value));
    if (!Number.isFinite(parsed) || Number.isNaN(parsed)) return;

    if (parsed <= 0) {
      onNotify('error', `La cantidad para "${item.nombre}" debe ser mayor a 0.`);
      setQtyInputs((prev) => ({ ...prev, [productoId]: '1' }));
      if (item.cantidad !== 1) {
        invalidateSignatureOnChange();
        setDraftItems((prev) => prev.map((it) => (it.producto_id === productoId ? { ...it, cantidad: 1 } : it)));
      }
      return;
    }

    if (parsed > item.stock_actual) {
      onNotify(
        'error',
        `Stock insuficiente para "${item.nombre}". Máximo disponible: ${item.stock_actual} unidad(es).`
      );
      const clamped = item.stock_actual;
      setQtyInputs((prev) => ({ ...prev, [productoId]: String(clamped) }));
      if (item.cantidad !== clamped) {
        invalidateSignatureOnChange();
        setDraftItems((prev) => prev.map((it) => (it.producto_id === productoId ? { ...it, cantidad: clamped } : it)));
      }
      return;
    }

    setQtyInputs((prev) => ({ ...prev, [productoId]: String(parsed) }));
    if (item.cantidad !== parsed) {
      invalidateSignatureOnChange();
      setDraftItems((prev) => prev.map((it) => (it.producto_id === productoId ? { ...it, cantidad: parsed } : it)));
    }
  }

  function handleBlurDraftQty(productoId: number) {
    const item = draftItems.find((it) => it.producto_id === productoId);
    if (!item) return;
    setQtyInputs((prev) => ({ ...prev, [productoId]: String(item.cantidad) }));
  }

  function handleRemoveDraftItem(productoId: number) {
    invalidateSignatureOnChange();
    setDraftItems((prev) => prev.filter((it) => it.producto_id !== productoId));
    setQtyInputs((prev) => {
      const next = { ...prev };
      delete next[productoId];
      return next;
    });
  }

  function validateDraftForSigning(): boolean {
    if (effectiveRequirente.trim().length < 3) {
      onNotify('error', 'El nombre del solicitante / equipo requirente es obligatorio.');
      return false;
    }
    if (draftItems.length === 0) {
      onNotify('error', 'Agrega al menos un artículo antes de firmar el comprobante.');
      return false;
    }
    const exceeded = draftItems.find((it) => it.cantidad > it.stock_actual || it.cantidad <= 0);
    if (exceeded) {
      onNotify(
        'error',
        `Cantidad inválida para "${exceeded.nombre}". Verifica que sea mayor a 0 y no supere el stock disponible (${exceeded.stock_actual}).`
      );
      return false;
    }
    return true;
  }

  function handleConfirmStep1Pdf() {
    if (!validateDraftForSigning()) return;
    setP12StructureError(null);
    setPdfConfirmed(true);
    onNotify(
      'success',
      'Paso 1 completado: PDF "Recibí Conforme" confirmado. Ahora firma con FirmaEC o certificado .p12 para enviarlo al Administrador.'
    );
  }

  function handleTriggerP12Picker() {
    if (!validateDraftForSigning()) return;
    setPdfConfirmed(true);
    setP12StructureError(null);
    p12InputRef.current?.click();
  }

  async function handleP12FileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setP12StructureError(null);
    setP12ModalError(null);
    setVerifiedCertMeta(null);

    if (!isAllowedP12File(file.name)) {
      const msg = 'Archivo no compatible. Selecciona un certificado digital PKCS#12 (.p12 o .pfx).';
      setP12StructureError(msg);
      onNotify('error', msg);
      return;
    }
    if (file.size === 0) {
      const msg = 'Archivo P12 dañado o con estructura incorrecta.';
      setP12StructureError(msg);
      onNotify('error', msg);
      return;
    }
    if (file.size > MAX_P12_BYTES) {
      const msg = 'El certificado digital supera el límite máximo permitido de 5 MB.';
      setP12StructureError(msg);
      onNotify('error', msg);
      return;
    }

    setValidatingP12Structure(true);
    try {
      const buffer = await file.arrayBuffer();
      const uint8 = new Uint8Array(buffer);
      const base64 = uint8ArrayToBase64(uint8);

      await apiRequest<{ valid: boolean; hasMac: boolean }>('/api/pedidos/p12/validar-archivo', {
        method: 'POST',
        body: JSON.stringify({
          p12_filename: file.name,
          p12_base64: base64,
        }),
      });

      setPendingP12({
        source: 'upload',
        filename: file.name,
        size: file.size,
        base64,
      });
      setP12Password('');
      setVerifiedCertMeta(null);
      setP12ModalError(null);
      setShowPasswordModal(true);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'No se pudo validar la estructura del certificado PKCS#12.';
      setP12StructureError(msg);
      onNotify('error', msg);
      setPendingP12(null);
    } finally {
      setValidatingP12Structure(false);
    }
  }

  async function handleVerifyP12Password(e: FormEvent) {
    e.preventDefault();
    if (!pendingP12) return;
    if (!p12Password) {
      setP12ModalError('Ingresa la contraseña de tu certificado digital (.p12 o .pfx).');
      return;
    }

    setVerifyingP12Cert(true);
    setP12ModalError(null);
    try {
      const response = await apiRequest<{ valid: boolean; metadata: SignatureMetadata }>(
        '/api/pedidos/p12/verificar',
        {
          method: 'POST',
          body: JSON.stringify({
            p12_filename: pendingP12.filename,
            p12_base64: pendingP12.base64,
            p12_password: p12Password,
          }),
        }
      );

      setVerifiedCertMeta(response.metadata);
      setP12ModalError(null);
    } catch (err) {
      setVerifiedCertMeta(null);
      setP12ModalError(
        err instanceof Error
          ? err.message
          : 'No se pudo verificar el certificado digital.'
      );
    } finally {
      setVerifyingP12Cert(false);
    }
  }

  async function submitSignedPedidoToAdmin(submission: SignedSubmissionState) {
    setSubmitting(true);
    try {
      await apiRequest('/api/pedidos', {
        method: 'POST',
        body: JSON.stringify({
          direccion_provincial: direccionProvincial.trim(),
          requirente: autoIdentityLabel,
          solicitud_numero: solicitudNumero.trim(),
          fecha_solicitud: fechaSolicitud,
          observacion: observacion.trim(),
          items: draftItems.map((it) => ({ producto_id: it.producto_id, cantidad: it.cantidad })),
          firma_token: submission.firmaToken,
          request_nonce: submission.requestNonce,
        }),
      });

      onNotify(
        'success',
        `Solicitud firmada por ${submission.metadata.titular} y enviada automáticamente al Administrador (Recibí Conforme).`
      );
      setDraftItems([]);
      setQtyInputs({});
      setObservacion('');
      clearSignatureState(false);
      await fetchData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo enviar la solicitud al Administrador.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExecuteP12Sign() {
    if (!pendingP12 || !verifiedCertMeta) return;
    if (!validateDraftForSigning()) return;
    if (!p12Password) {
      setP12ModalError('Ingresa la contraseña de tu certificado digital para firmar.');
      return;
    }

    const freshNonce = generateRequestNonce();
    setSigningInProgress(true);
    setP12ModalError(null);
    try {
      const pdfBase64 = uint8ArrayToBase64(draftPdfBytes);
      const response = await apiRequest<{
        firma_token: string;
        request_nonce: string;
        pdf_base64: string;
        pdf_sha256: string;
        metadata: SignatureMetadata;
      }>('/api/pedidos/firmar', {
        method: 'POST',
        body: JSON.stringify({
          direccion_provincial: direccionProvincial.trim(),
          requirente: autoIdentityLabel,
          solicitud_numero: solicitudNumero.trim(),
          fecha_solicitud: fechaSolicitud,
          observacion: observacion.trim(),
          items: draftItems.map((it) => ({ producto_id: it.producto_id, cantidad: it.cantidad })),
          request_nonce: freshNonce,
          pdf_base64: pdfBase64,
          p12_filename: pendingP12.filename,
          p12_base64: pendingP12.base64,
          p12_password: p12Password,
        }),
      });

      const nextSignedBytes = base64ToUint8Array(response.pdf_base64);
      const nextSignedState: SignedSubmissionState = {
        firmaToken: response.firma_token,
        requestNonce: response.request_nonce,
        pdfSha256: response.pdf_sha256,
        p12Filename: pendingP12.filename,
        metadata: response.metadata,
      };
      setSignedPdfBytes(nextSignedBytes);
      setRequestNonce(response.request_nonce);
      setSignedState(nextSignedState);

      // Discard .p12 base64 and password from client state immediately
      setPendingP12(null);
      setP12Password('');
      setVerifiedCertMeta(null);
      setP12ModalError(null);
      setP12StructureError(null);
      setShowPasswordModal(false);
      if (p12InputRef.current) p12InputRef.current.value = '';

      if (autoSendAfterSign) {
        await submitSignedPedidoToAdmin(nextSignedState);
      } else {
        onNotify(
          'success',
          `PDF "Recibí Conforme" firmado por ${response.metadata.titular}. Pulsa "Enviar solicitud al Administrador" para finalizar.`
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'No se pudo firmar el documento con el certificado digital.';
      setP12ModalError(msg);
      onNotify('error', msg);
    } finally {
      setSigningInProgress(false);
    }
  }

  async function handleExternalFirmaEcPdfSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!validateDraftForSigning()) return;

    setP12StructureError(null);
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      const msg = 'Selecciona el archivo PDF firmado con la aplicación FirmaEC (.pdf).';
      setP12StructureError(msg);
      onNotify('error', msg);
      return;
    }
    if (file.size === 0 || file.size > MAX_P12_BYTES) {
      const msg = 'El archivo PDF firmado está vacío o supera el límite permitido de 5 MB.';
      setP12StructureError(msg);
      onNotify('error', msg);
      return;
    }

    setValidatingFirmaEc(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const pdfBase64 = uint8ArrayToBase64(buf);
      const freshNonce = generateRequestNonce();

      const response = await apiRequest<{
        firma_token: string;
        request_nonce: string;
        pdf_base64: string;
        pdf_sha256: string;
        metadata: SignatureMetadata;
      }>('/api/pedidos/validar-pdf-firmado', {
        method: 'POST',
        body: JSON.stringify({
          direccion_provincial: direccionProvincial.trim(),
          requirente: autoIdentityLabel,
          solicitud_numero: solicitudNumero.trim(),
          fecha_solicitud: fechaSolicitud,
          observacion: observacion.trim(),
          items: draftItems.map((it) => ({ producto_id: it.producto_id, cantidad: it.cantidad })),
          request_nonce: freshNonce,
          pdf_base64: pdfBase64,
          pdf_filename: file.name,
        }),
      });

      const nextSignedBytes = base64ToUint8Array(response.pdf_base64);
      const nextSignedState: SignedSubmissionState = {
        firmaToken: response.firma_token,
        requestNonce: response.request_nonce,
        pdfSha256: response.pdf_sha256,
        p12Filename: file.name,
        metadata: response.metadata,
      };
      setSignedPdfBytes(nextSignedBytes);
      setRequestNonce(response.request_nonce);
      setSignedState(nextSignedState);
      setPdfConfirmed(true);

      if (autoSendAfterSign) {
        await submitSignedPedidoToAdmin(nextSignedState);
      } else {
        onNotify(
          'success',
          `FirmaEC verificada (${response.metadata.titular}). Lista para enviarse al Administrador.`
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'No se pudo validar la firma electrónica del PDF cargado desde FirmaEC.';
      setP12StructureError(msg);
      onNotify('error', msg);
    } finally {
      setValidatingFirmaEc(false);
    }
  }

  async function handleConfirmAndSubmitPedido() {
    if (!signedState) {
      onNotify('error', 'Debes firmar el comprobante PDF (Recibí Conforme) antes de enviarlo al Administrador.');
      return;
    }
    if (!validateDraftForSigning()) return;
    await submitSignedPedidoToAdmin(signedState);
  }

  async function handleApproveAndDispatch(ped: Pedido) {
    setProcessingId(ped.id);
    try {
      const result = await apiRequest<{ numero_egreso: string; items: Salida[] }>(
        `/api/pedidos/${ped.id}/aprobar`,
        { method: 'POST' }
      );
      generateEgresoPdfFromSalidas(result.items);
      onNotify(
        'success',
        `Pedido ${ped.numero_pedido} despachado como Egreso N° ${result.numero_egreso}. Comprobante PDF generado.`
      );
      await fetchData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo aprobar el pedido.');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleConfirmReject(e: FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    setRejecting(true);
    try {
      await apiRequest(`/api/pedidos/${rejectTarget.id}/rechazar`, {
        method: 'POST',
        body: JSON.stringify({ motivo_rechazo: motivoRechazo.trim() }),
      });
      onNotify('success', `Pedido ${rejectTarget.numero_pedido} marcado como rechazado.`);
      setRejectTarget(null);
      setMotivoRechazo('');
      await fetchData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo rechazar el pedido.');
    } finally {
      setRejecting(false);
    }
  }

  async function handleDownloadEgresoPdf(ped: Pedido) {
    try {
      const rows = await apiRequest<Salida[]>(`/api/pedidos/${ped.id}/egreso`);
      generateEgresoPdfFromSalidas(rows);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo generar el PDF del egreso.');
    }
  }

  async function handleDownloadAttachment(ped: Pedido) {
    try {
      await apiDownload(`/api/pedidos/${ped.id}/archivo`, ped.archivo_nombre || `respaldo_${ped.numero_pedido}`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo descargar el documento adjunto.');
    }
  }

  async function handleViewSignedPdf(ped: Pedido, mode: 'recibi' | 'completa' = 'completa') {
    const effectiveMode: 'recibi' | 'completa' =
      mode === 'recibi' || !ped.tiene_firma_entrega ? 'recibi' : 'completa';
    setPreviewModalPedido(ped);
    setPreviewModalMode(effectiveMode);
    setPreviewModalBytes(null);
    setLoadingModalPdf(true);
    try {
      const url =
        effectiveMode === 'recibi'
          ? `/api/pedidos/${ped.id}/pdf-firmado?version=recibi`
          : `/api/pedidos/${ped.id}/pdf-firmado`;
      const bytes = await apiFetchBytes(url);
      setPreviewModalBytes(bytes);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo cargar el PDF firmado.');
      setPreviewModalPedido(null);
    } finally {
      setLoadingModalPdf(false);
    }
  }

  function openAdminSignModal(ped: Pedido) {
    setAdminSignTarget(ped);
    setAdminPendingP12(null);
    setAdminP12Password('');
    setAdminSignError(null);
  }

  function closeAdminSignModal() {
    setAdminSignTarget(null);
    setAdminPendingP12(null);
    setAdminP12Password('');
    setAdminSignError(null);
    if (adminP12InputRef.current) adminP12InputRef.current.value = '';
    if (adminFirmaEcInputRef.current) adminFirmaEcInputRef.current.value = '';
  }

  async function handleAdminP12FileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAdminSignError(null);

    if (!isAllowedP12File(file.name)) {
      setAdminSignError('Archivo no compatible. Selecciona un certificado digital PKCS#12 (.p12 o .pfx).');
      return;
    }
    if (file.size === 0 || file.size > MAX_P12_BYTES) {
      setAdminSignError('El archivo .p12/.pfx está vacío o supera el límite máximo permitido de 5 MB.');
      return;
    }

    try {
      const base64 = uint8ArrayToBase64(new Uint8Array(await file.arrayBuffer()));
      await apiRequest('/api/pedidos/p12/validar-archivo', {
        method: 'POST',
        body: JSON.stringify({ p12_filename: file.name, p12_base64: base64 }),
      });
      setAdminPendingP12({
        source: 'upload',
        filename: file.name,
        size: file.size,
        base64,
      });
      setAdminP12Password('');
    } catch (err) {
      setAdminSignError(err instanceof Error ? err.message : 'No se pudo validar el archivo .p12.');
    }
  }

  async function handleExecuteAdminEntregueSign(e: FormEvent) {
    e.preventDefault();
    if (!adminSignTarget || !adminPendingP12) return;
    if (!adminP12Password) {
      setAdminSignError('Ingresa la contraseña de tu certificado digital (.p12 / .pfx).');
      return;
    }

    setAdminSigning(true);
    setAdminSignError(null);
    const targetPedido = adminSignTarget;
    try {
      const res = await apiRequest<{
        ok: boolean;
        signatureCount: number;
        firma_entrega_titular: string;
      }>(`/api/pedidos/${targetPedido.id}/firmar-entrega`, {
        method: 'POST',
        body: JSON.stringify({
          p12_filename: adminPendingP12.filename,
          p12_base64: adminPendingP12.base64,
          p12_password: adminP12Password,
        }),
      });

      closeAdminSignModal();
      onNotify(
        'success',
        `Firma "Entregué Conforme" (${res.firma_entrega_titular}) estampada en ${targetPedido.numero_pedido}. El PDF ahora contiene ambas firmas.`
      );
      await fetchData();
      await handleViewSignedPdf({ ...targetPedido, tiene_firma_entrega: true, firma_entrega_titular: res.firma_entrega_titular }, 'completa');
    } catch (err) {
      setAdminSignError(
        err instanceof Error ? err.message : 'Error al procesar la firma electrónica en Entregué Conforme.'
      );
    } finally {
      setAdminSigning(false);
    }
  }

  async function handleAdminFirmaEcPdfSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !adminSignTarget) return;

    setAdminSignError(null);
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setAdminSignError('Selecciona el archivo PDF firmado con FirmaEC (.pdf).');
      return;
    }
    if (file.size === 0 || file.size > MAX_P12_BYTES * 2) {
      setAdminSignError('El PDF seleccionado está vacío o supera el tamaño permitido.');
      return;
    }

    setAdminSigning(true);
    const targetPedido = adminSignTarget;
    try {
      const base64 = uint8ArrayToBase64(new Uint8Array(await file.arrayBuffer()));
      const res = await apiRequest<{
        ok: boolean;
        signatureCount: number;
        firma_entrega_titular: string;
      }>(`/api/pedidos/${targetPedido.id}/firmar-entrega`, {
        method: 'POST',
        body: JSON.stringify({ signed_pdf_base64: base64 }),
      });

      closeAdminSignModal();
      onNotify(
        'success',
        `PDF con doble firma (Entregué y Recibí Conforme) validado correctamente (${res.signatureCount} firmas).`
      );
      await fetchData();
      await handleViewSignedPdf({ ...targetPedido, tiene_firma_entrega: true, firma_entrega_titular: res.firma_entrega_titular }, 'completa');
    } catch (err) {
      setAdminSignError(
        err instanceof Error ? err.message : 'No se pudo validar el PDF firmado con FirmaEC.'
      );
    } finally {
      setAdminSigning(false);
    }
  }

  async function handleVerifyFirma(ped: Pedido) {
    setVerifyTarget(ped);
    setVerifyResult(null);
    setVerifyingFirma(true);
    try {
      const res = await apiRequest<VerifyFirmaResponse>(`/api/pedidos/${ped.id}/verificar-firma`);
      setVerifyResult(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al verificar la firma.');
      setVerifyTarget(null);
    } finally {
      setVerifyingFirma(false);
    }
  }

  async function handleViewAudit(ped: Pedido) {
    setAuditTarget(ped);
    setAuditEvents([]);
    setLoadingAudit(true);
    try {
      const events = await apiRequest<PedidoAuditoriaEvent[]>(`/api/pedidos/${ped.id}/auditoria`);
      setAuditEvents(events);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al consultar la auditoría.');
      setAuditTarget(null);
    } finally {
      setLoadingAudit(false);
    }
  }

  const selectedProduct = productos.find((p) => p.id === Number(selectedProdId));
  const activePdfBytes = signedPdfBytes ?? draftPdfBytes;
  const totalUnidades = draftItems.reduce((acc, it) => acc + it.cantidad, 0);

  return (
    <div className="space-y-6">
      {/* Split-Screen Workspace: Form (Left) + Real-Time PDF Viewer & .p12 Signature (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT PANEL: Request Form & Items */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl shadow-sm p-4 sm:p-6 space-y-5">
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200">
            <div className="flex items-center gap-2.5">
              <div className="p-2 bg-blue-50 text-blue-900 rounded-lg">
                <ClipboardList className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900">Pedir ítems</h2>
                <p className="text-xs text-slate-500">
                  Completa los artículos; el comprobante PDF se actualiza en tiempo real
                </p>
              </div>
            </div>
            {isSigned && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md shrink-0">
                <Lock className="w-3 h-3" />
                Firmado
              </span>
            )}
          </div>

          {isSigned && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="text-xs text-emerald-900">
                <p className="font-semibold">Solicitud firmada electrónicamente (.p12)</p>
                <p className="text-[11px] text-emerald-800">
                  Cualquier cambio en artículos, cantidades, fecha u observaciones invalidará la firma y requerirá volver a firmar.
                </p>
              </div>
              <button
                type="button"
                onClick={() => clearSignatureState(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg shrink-0 cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>Anular firma</span>
              </button>
            </div>
          )}

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 break-words">
                Cuenta autenticada verificada: {currentUser.nombre_completo}{' '}
                <span className="font-mono text-emerald-700">(@{currentUser.username})</span>
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Los pedidos se vinculan exclusivamente a tu cuenta y el campo solicitante está bloqueado para evitar ediciones o solicitudes en nombre de terceros.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Dirección Provincial</label>
              <input
                type="text"
                required
                value={direccionProvincial}
                onChange={(e) => {
                  invalidateSignatureOnChange();
                  setDireccionProvincial(e.target.value);
                }}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Usuario solicitante (bloqueado)
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  readOnly
                  disabled
                  aria-readonly="true"
                  tabIndex={-1}
                  value={effectiveRequirente}
                  title="Campo bloqueado y vinculado automáticamente a tu cuenta autenticada"
                  className="w-full pl-3 pr-8 py-2 text-xs border border-slate-200 bg-slate-100 text-slate-700 rounded-lg cursor-not-allowed select-none"
                />
                <Lock className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Solicitud de Proveeduría N° (automática anual)
              </label>
              <input
                type="text"
                readOnly
                tabIndex={-1}
                value={solicitudNumero}
                placeholder={`001-DPLR-${solicitudYear}`}
                className="w-full px-3 py-2 text-xs font-mono font-semibold border border-slate-200 bg-slate-100 text-slate-800 rounded-lg cursor-not-allowed select-none"
              />
              <p className="text-[10px] text-slate-500 mt-1">
                Numeración secuencial automática con reinicio cada año ({solicitudYear}).
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Fecha de solicitud</label>
              <input
                type="date"
                required
                value={fechaSolicitud}
                onChange={(e) => {
                  invalidateSignatureOnChange();
                  setFechaSolicitud(e.target.value);
                }}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
          </div>

          {/* Searchable Product Picker */}
          <div className="pt-3 border-t border-slate-200 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-800">
                Selección de artículos disponibles
              </label>
              <span className="text-[11px] font-mono text-slate-500">
                {availableProducts.length} con stock
              </span>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder="Buscar artículo por nombre, código o categoría..."
                className="w-full pl-8 pr-8 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
              {productSearch && (
                <button
                  type="button"
                  onClick={() => setProductSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <select
                value={selectedProdId}
                onChange={(e) => setSelectedProdId(e.target.value)}
                className="flex-1 min-w-0 px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                {availableProducts.length === 0 ? (
                  <option value="">Sin coincidencias con stock disponible...</option>
                ) : (
                  availableProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.codigo}] {p.nombre} (Disp: {p.stock_actual})
                    </option>
                  ))
                )}
              </select>

              <div className="flex items-center gap-2 shrink-0">
                <input
                  type="number"
                  min={1}
                  max={selectedProduct ? selectedProduct.stock_actual : undefined}
                  step={1}
                  disabled={!selectedProduct}
                  value={itemQty}
                  onChange={(e) => setItemQty(e.target.value)}
                  className="w-20 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700 disabled:bg-slate-100"
                />
                <button
                  type="button"
                  disabled={!selectedProduct}
                  onClick={handleAddItem}
                  className="inline-flex items-center gap-1 px-3 py-2 bg-blue-900 hover:bg-blue-950 text-white text-xs font-semibold rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Agregar</span>
                </button>
              </div>
            </div>

            {selectedProduct && (
              <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
                <span className="truncate max-w-full sm:max-w-[260px]">
                  <strong className="text-slate-800">{selectedProduct.codigo}</strong> · {selectedProduct.categoria_nombre}
                </span>
                <span className="font-mono text-slate-700">
                  Medida: <strong>{extractMedida(selectedProduct.descripcion)}</strong> · Stock:{' '}
                  <strong className="text-emerald-700">{selectedProduct.stock_actual}</strong>
                </span>
              </div>
            )}

            {draftItems.length > 0 && (
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs min-w-[340px]">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="py-2 px-3">Artículo</th>
                        <th className="py-2 px-2 text-right">Disp.</th>
                        <th className="py-2 px-2 text-right">Cant.</th>
                        <th className="py-2 px-2"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {draftItems.map((it) => {
                        const exceeds = it.cantidad > it.stock_actual || it.cantidad <= 0;
                        const inputVal = qtyInputs[it.producto_id] ?? String(it.cantidad);
                        return (
                          <tr key={it.producto_id}>
                            <td className="py-2 px-3">
                              <p className="font-medium text-slate-900 truncate max-w-[140px] sm:max-w-[200px]">
                                {it.nombre}
                              </p>
                              <p className="font-mono text-[11px] text-slate-500">
                                {it.codigo} · {it.medida}
                              </p>
                            </td>
                            <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600">
                              {it.stock_actual}
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                min={1}
                                max={it.stock_actual}
                                step={1}
                                value={inputVal}
                                onChange={(e) => handleUpdateDraftQty(it.producto_id, e.target.value)}
                                onBlur={() => handleBlurDraftQty(it.producto_id)}
                                className={`w-16 px-2 py-1 text-right font-mono rounded border ${
                                  exceeds ? 'border-red-500 text-red-700 bg-red-50' : 'border-slate-300'
                                }`}
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <button
                                type="button"
                                onClick={() => handleRemoveDraftItem(it.producto_id)}
                                title="Eliminar artículo"
                                className="p-1 text-slate-400 hover:text-red-700 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="px-3 py-2 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-600">
                  <span>{draftItems.length} ítem(s) en la solicitud</span>
                  <span className="font-mono font-semibold text-slate-900">Total: {totalUnidades} unidad(es)</span>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Observaciones / Justificación</label>
            <textarea
              rows={3}
              value={observacion}
              onChange={(e) => {
                invalidateSignatureOnChange();
                setObservacion(e.target.value);
              }}
              placeholder="Justificación o detalle de entrega"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>
        </div>

        {/* RIGHT PANEL: Real-Time PDF Preview + Embedded Signature Block (.p12) */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden flex flex-col">
          <div className="px-3.5 sm:px-5 py-3.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <FileText className="w-4 h-4 text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm font-semibold">
                  Comprobante PDF · Formulario N° 05023
                </h3>
                <p className="text-[11px] text-slate-300">
                  {signedState
                    ? 'Documento firmado electrónicamente con certificado PKCS#12 (.p12)'
                    : 'Vista previa sincronizada en tiempo real — sin botón manual'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {signedState ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 rounded text-[11px] font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Firma válida PKCS#7
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-500/20 text-amber-200 border border-amber-400/40 rounded text-[11px] font-semibold">
                  <FileSignature className="w-3.5 h-3.5" />
                  Pendiente de firma (.p12)
                </span>
              )}

              <button
                type="button"
                onClick={() =>
                  downloadBytesAsFile(
                    activePdfBytes,
                    signedState ? 'SOLICITUD_EGRESO_FIRMADA.pdf' : 'BORRADOR_SOLICITUD_EGRESO.pdf'
                  )
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded-lg border border-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar</span>
              </button>
            </div>
          </div>

          {/* Real-Time Canvas PDF Viewer (no iframe / blob navigation) */}
          <div className="border-b border-slate-200">
            <PdfCanvasViewer pdfBytes={activePdfBytes} heightClassName="h-[380px] sm:h-[500px] lg:h-[560px]" />
          </div>

          {/* Embedded 2-Step Control Block at the bottom of the PDF viewer */}
          <div className="p-3.5 sm:p-5 bg-slate-50 space-y-4">
            <input
              ref={p12InputRef}
              type="file"
              accept=".p12,.pfx,application/x-pkcs12"
              onChange={handleP12FileSelected}
              className="hidden"
            />
            <input
              ref={firmaEcInputRef}
              type="file"
              accept=".pdf,application/pdf"
              onChange={handleExternalFirmaEcPdfSelected}
              className="hidden"
            />

            {/* Two-Step Progress Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div
                className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center gap-2.5 ${
                  pdfConfirmed || signedState
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-white border-blue-900/30 text-slate-900'
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${
                    pdfConfirmed || signedState ? 'bg-emerald-700 text-white' : 'bg-blue-900 text-white'
                  }`}
                >
                  1
                </span>
                <div className="min-w-0">
                  <p className="font-bold">Paso 1 · Confirmar PDF (Recibí Conforme)</p>
                  <p className="text-[11px] opacity-80">
                    {pdfConfirmed || signedState
                      ? 'Comprobante confirmado y listo para firmar'
                      : 'Revisa artículos y confirma el documento'}
                  </p>
                </div>
              </div>

              <div
                className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center gap-2.5 ${
                  signedState
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : pdfConfirmed
                      ? 'bg-white border-blue-900/30 text-slate-900'
                      : 'bg-slate-100 border-slate-200 text-slate-500'
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${
                    signedState
                      ? 'bg-emerald-700 text-white'
                      : pdfConfirmed
                        ? 'bg-blue-900 text-white'
                        : 'bg-slate-300 text-slate-700'
                  }`}
                >
                  2
                </span>
                <div className="min-w-0">
                  <p className="font-bold">Paso 2 · FirmaEC y envío al Administrador</p>
                  <p className="text-[11px] opacity-80">
                    {signedState
                      ? 'Firmado y validado criptográficamente'
                      : 'Al firmar se enviará automáticamente'}
                  </p>
                </div>
              </div>
            </div>

            {p12StructureError && !signedState && (
              <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2.5 text-xs text-red-800">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <div className="space-y-0.5 flex-1">
                  <p className="font-semibold text-red-900">Error al validar el archivo o firma electrónica</p>
                  <p>{p12StructureError}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setP12StructureError(null)}
                  className="text-red-500 hover:text-red-700 cursor-pointer"
                  aria-label="Cerrar alerta"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {!pdfConfirmed && !signedState ? (
              <div className="p-4 bg-white border-2 border-dashed border-blue-900/30 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-slate-900 flex items-center gap-2">
                    <FileCheck2 className="w-4 h-4 text-blue-900" />
                    <span>Paso 1 · Confirmar PDF de Recibí Conforme</span>
                  </h4>
                  <p className="text-xs text-slate-600">
                    Verifica los artículos en el comprobante Formulario N° 05023 superior y confirma el PDF para habilitar
                    la firma electrónica ecuatoriana (FirmaEC / .p12).
                  </p>
                </div>
                <button
                  type="button"
                  disabled={draftItems.length === 0}
                  onClick={handleConfirmStep1Pdf}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-900 hover:bg-blue-950 text-white text-xs font-semibold rounded-lg shadow-sm disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Confirmar PDF</span>
                </button>
              </div>
            ) : !signedState ? (
              <div className="p-4 bg-white border-2 border-blue-900/25 rounded-xl space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-blue-900" />
                      <h4 className="text-xs font-bold uppercase tracking-wide text-slate-900">
                        Paso 2 · Firma Electrónica Ecuatoriana (Recibí Conforme)
                      </h4>
                    </div>
                    <p className="text-xs text-slate-600">
                      Firma con tu certificado <span className="font-mono font-semibold">.p12 / .pfx</span> (FirmaEC /
                      BCE / Security Data) o sube el PDF firmado desde la aplicación nacional{' '}
                      <strong className="text-slate-800">FirmaEC</strong>.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setPdfConfirmed(false)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    <span>Modificar solicitud</span>
                  </button>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoSendAfterSign}
                    onChange={(e) => setAutoSendAfterSign(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700"
                  />
                  <span>
                    Enviar solicitud automáticamente al Administrador (apartado Recibí Conforme) al completar la firma
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={validatingP12Structure || submitting}
                    onClick={handleTriggerP12Picker}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-900 hover:bg-blue-950 text-white text-xs font-semibold rounded-lg shadow-sm disabled:opacity-60 cursor-pointer"
                  >
                    <FileSignature className="w-4 h-4" />
                    <span>
                      {validatingP12Structure
                        ? 'Validando certificado...'
                        : 'Subir certificado FirmaEC (.p12 / .pfx)'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      downloadBytesAsFile(
                        draftPdfBytes,
                        `SOLICITUD_${solicitudNumero || 'BORRADOR'}_PARA_FIRMAEC.pdf`
                      )
                    }
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 text-xs font-medium rounded-lg cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Descargar para app FirmaEC</span>
                  </button>

                  <button
                    type="button"
                    disabled={validatingFirmaEc || submitting}
                    onClick={() => firmaEcInputRef.current?.click()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 bg-white hover:bg-blue-50 text-blue-900 border border-blue-300 text-xs font-semibold rounded-lg disabled:opacity-60 cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>{validatingFirmaEc ? 'Validando FirmaEC...' : 'Subir PDF firmado con FirmaEC'}</span>
                  </button>
                </div>

                <p className="text-[11px] text-slate-500">
                  La clave de tu certificado .p12 se procesa únicamente en memoria para firmar y validar la firma PKCS#7, sin
                  almacenarse en el servidor.
                </p>
              </div>
            ) : (
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <BadgeCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-xs font-bold text-emerald-950 uppercase tracking-wide">
                        Recibí Conforme Firmado y Validado Criptográficamente
                      </h4>
                      <p className="text-xs text-emerald-900 mt-0.5">
                        Titular de la firma: <span className="font-semibold">{signedState.metadata.titular}</span>
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={validatingP12Structure || submitting}
                      onClick={handleTriggerP12Picker}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-xs font-medium rounded-lg disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{validatingP12Structure ? 'Validando...' : 'Cambiar firma'}</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] bg-white/80 border border-emerald-200 rounded-lg p-3 text-slate-700">
                  <p className="truncate">
                    <span className="font-semibold text-slate-900">Titular:</span> {signedState.metadata.titular}
                  </p>
                  <p className="truncate font-mono">
                    <span className="font-sans font-semibold text-slate-900">Serie:</span> {signedState.metadata.serie}
                  </p>
                  <p className="truncate">
                    <span className="font-semibold text-slate-900">Certificado / Archivo:</span> {signedState.p12Filename}
                  </p>
                  <p className="truncate font-mono">
                    <span className="font-sans font-semibold text-slate-900">SHA-256 PDF:</span>{' '}
                    {signedState.pdfSha256.slice(0, 18)}...
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                  <p className="text-[11px] text-emerald-900">
                    El PDF firmado en Recibí Conforme está listo para ser enviado al apartado del Administrador.
                  </p>

                  <button
                    type="button"
                    disabled={submitting || draftItems.length === 0}
                    onClick={handleConfirmAndSubmitPedido}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-45 shrink-0 cursor-pointer"
                  >
                    <FileCheck2 className="w-4 h-4" />
                    <span>{submitting ? 'Enviando al Administrador...' : 'Enviar solicitud al Administrador'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* BOTTOM SECTION: Pedidos Tray & Bodega Dispatch */}
      <div className="space-y-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {canDispatch ? 'Bandeja de solicitudes de egreso recibidas' : 'Historial de mis solicitudes de egreso'}
            </h3>
            <p className="text-xs text-slate-500">
              {canDispatch
                ? 'Verifica la firma electrónica .p12, aprueba pedidos para descontar stock y genera el Egreso N° 05023'
                : 'Consulta tus solicitudes firmadas, verifica su integridad digital y descarga el comprobante despachado'}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                fetchData();
              }}
              className="relative w-full sm:w-auto"
            >
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar pedido..."
                className="w-full sm:w-auto pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </form>
            <select
              value={estadoFilter}
              onChange={(e) => setEstadoFilter(e.target.value)}
              className="w-full sm:w-auto px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-700"
            >
              <option value="TODOS">Todos los estados</option>
              <option value="PENDIENTE">Pendientes</option>
              <option value="DESPACHADO">Despachados</option>
              <option value="RECHAZADO">Rechazados</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-24 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : pedidos.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
            <ClipboardList className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="mt-3 text-sm font-medium text-slate-800">No hay solicitudes registradas</p>
            <p className="mt-1 text-xs text-slate-500">
              Usa el formulario superior para generar, firmar con .p12 y enviar una solicitud de egreso.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {pedidos.map((ped) => {
              const statusColor =
                ped.estado === 'DESPACHADO'
                  ? 'text-emerald-700'
                  : ped.estado === 'RECHAZADO'
                    ? 'text-red-700'
                    : 'text-amber-700';

              return (
                <div key={ped.id} className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-5 space-y-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="font-mono text-sm font-bold text-slate-900">{ped.numero_pedido}</span>
                        <span className={`text-xs font-semibold ${statusColor}`}>
                          {ped.estado === 'DESPACHADO'
                            ? `Despachado · Egreso N° ${ped.numero_egreso}`
                            : ped.estado === 'RECHAZADO'
                              ? 'Rechazado'
                              : 'Pendiente de aprobación'}
                        </span>
                        {ped.tiene_pdf_firmado && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-blue-50 text-blue-900 border border-blue-200 rounded">
                            <ShieldCheck className="w-3 h-3" />
                            Recibí Conforme: {ped.firma_titular || ped.solicitante_nombre}
                          </span>
                        )}
                        {ped.tiene_firma_entrega && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-emerald-50 text-emerald-900 border border-emerald-200 rounded">
                            <BadgeCheck className="w-3 h-3" />
                            Entregué Conforme: {ped.firma_entrega_titular}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 mt-1">
                        Requirente: <span className="font-medium text-slate-800">{ped.requirente}</span> · Usuario:{' '}
                        <span>
                          {ped.solicitante_nombre}{' '}
                          <span className="font-mono text-slate-500">(@{ped.solicitante_username})</span>
                        </span>
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5 font-mono">
                        Fecha: {ped.fecha_solicitud}
                        {ped.solicitud_numero ? ` · Solicitud N° ${ped.solicitud_numero}` : ''}
                        {ped.pdf_sha256 ? ` · SHA-256: ${ped.pdf_sha256.slice(0, 12)}...` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {ped.tiene_pdf_firmado && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleViewSignedPdf(ped, 'recibi')}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-blue-900 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Recibí Conforme (PDF)</span>
                          </button>

                          {ped.tiene_firma_entrega && (
                            <button
                              type="button"
                              onClick={() => handleViewSignedPdf(ped, 'completa')}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-lg cursor-pointer"
                            >
                              <FileCheck2 className="w-3.5 h-3.5" />
                              <span>Ver PDF (2 firmas)</span>
                            </button>
                          )}

                          {canDispatch && (
                            <button
                              type="button"
                              onClick={() => openAdminSignModal(ped)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer ${
                                ped.tiene_firma_entrega
                                  ? 'text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200'
                                  : 'text-white bg-blue-900 hover:bg-blue-950 shadow-xs'
                              }`}
                            >
                              <FileSignature className="w-3.5 h-3.5" />
                              <span>
                                {ped.tiene_firma_entrega
                                  ? 'Actualizar firma Entregué Conforme'
                                  : 'Subir firma (Entregué Conforme)'}
                              </span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleVerifyFirma(ped)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg cursor-pointer"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>Verificar firmas</span>
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => handleViewAudit(ped)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>Auditoría</span>
                      </button>

                      {ped.archivo_nombre && (
                        <button
                          type="button"
                          onClick={() => handleDownloadAttachment(ped)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span className="max-w-[140px] truncate">{ped.archivo_nombre}</span>
                        </button>
                      )}

                      {ped.estado === 'DESPACHADO' && (
                        <button
                          type="button"
                          onClick={() => handleDownloadEgresoPdf(ped)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-blue-900 rounded-lg cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>PDF Egreso N° {ped.numero_egreso}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Items table */}
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs min-w-[420px]">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                            <th className="py-2 px-3">Código</th>
                            <th className="py-2 px-3">Artículo</th>
                            <th className="py-2 px-3 text-right">Solicitado</th>
                            {ped.estado === 'PENDIENTE' && canDispatch && (
                              <th className="py-2 px-3 text-right">Stock actual</th>
                            )}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {ped.items.map((item) => (
                            <tr key={item.id}>
                              <td className="py-2 px-3 font-mono text-slate-600">{item.producto_codigo}</td>
                              <td className="py-2 px-3 font-medium text-slate-900">{item.producto_nombre}</td>
                              <td className="py-2 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                                {item.cantidad}
                              </td>
                              {ped.estado === 'PENDIENTE' && canDispatch && (
                                <td
                                  className={`py-2 px-3 text-right font-mono tabular-nums ${
                                    item.stock_actual < item.cantidad ? 'text-red-700 font-semibold' : 'text-slate-600'
                                  }`}
                                >
                                  {item.stock_actual}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {ped.observacion && (
                    <p className="text-xs text-slate-600">
                      <span className="font-medium text-slate-700">Observación:</span> {ped.observacion}
                    </p>
                  )}

                  {ped.estado === 'RECHAZADO' && ped.motivo_rechazo && (
                    <div className="px-3 py-2 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
                      <span className="font-semibold">Motivo de rechazo:</span> {ped.motivo_rechazo}
                      {ped.atendido_por_nombre ? ` (Atendido por ${ped.atendido_por_nombre})` : ''}
                    </div>
                  )}

                  {ped.estado === 'PENDIENTE' && canDispatch && (
                    <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[11px] text-slate-500">
                        {ped.tiene_firma_entrega ? (
                          <span className="text-emerald-700 font-medium">
                            PDF completo con firma del empleado (Recibí Conforme) y Administrador (Entregué Conforme).
                          </span>
                        ) : (
                          <span>
                            Recibí Conforme firmado por empleado. Sube tu firma en{' '}
                            <strong className="text-slate-700">Entregué Conforme</strong> antes o al despachar.
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setRejectTarget(ped);
                            setMotivoRechazo('');
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Rechazar</span>
                        </button>
                        <button
                          type="button"
                          disabled={processingId === ped.id}
                          onClick={() => handleApproveAndDispatch(ped)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-60 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {processingId === ped.id ? 'Despachando...' : 'Aprobar y despachar'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Password & Verification Modal for .p12/.pfx Cryptographic Signing */}
      {showPasswordModal && pendingP12 && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-900" />
                <h3 className="text-base font-semibold text-slate-900">Verificar y firmar con certificado</h3>
              </div>
              <button
                type="button"
                onClick={closeP12Modal}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!verifiedCertMeta ? (
              <form onSubmit={handleVerifyP12Password} className="p-6 space-y-4">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 truncate">{pendingP12.filename}</span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[10px] font-semibold shrink-0">
                      <CheckCircle2 className="w-3 h-3" />
                      Estructura PKCS#12 válida
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Tamaño: {((pendingP12.size || 0) / 1024).toFixed(1)} KB · Formato PKCS#12
                  </p>
                </div>

                {p12ModalError && (
                  <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-800">
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <span>{p12ModalError}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Contraseña del certificado digital (.p12 / .pfx)
                  </label>
                  <input
                    type="password"
                    required
                    autoFocus
                    autoComplete="off"
                    value={p12Password}
                    onChange={(e) => {
                      setP12Password(e.target.value);
                      if (p12ModalError) setP12ModalError(null);
                    }}
                    placeholder="Ingresa la contraseña de tu firma electrónica"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                  <p className="text-[11px] text-slate-500 mt-1.5">
                    Primero validaremos tu certificado, vigencia y clave privada antes de estampar la firma en el PDF.
                  </p>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={closeP12Modal}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={verifyingP12Cert || !p12Password}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-950 rounded-lg disabled:opacity-60 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{verifyingP12Cert ? 'Verificando certificado...' : 'Verificar certificado'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="p-6 space-y-4">
                <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-xs font-bold text-emerald-950 uppercase tracking-wide">
                        Certificado verificado correctamente
                      </h4>
                      <p className="text-[11px] text-emerald-800">
                        Válido para firma electrónica PDF. Listo para firmar el comprobante.
                      </p>
                    </div>
                  </div>

                  <div className="bg-white/90 border border-emerald-200 rounded-lg p-3 text-xs text-slate-700 space-y-1.5">
                    <p>
                      <span className="font-semibold text-slate-900">Titular de la firma:</span>{' '}
                      {verifiedCertMeta.titular}
                    </p>
                    <p className="font-mono text-[11px]">
                      <span className="font-sans font-semibold text-slate-900">Serie:</span> {verifiedCertMeta.serie}
                    </p>
                    <p className="text-[11px]">
                      <span className="font-semibold text-slate-900">Vigencia:</span>{' '}
                      {verifiedCertMeta.validaDesde.slice(0, 10)} al {verifiedCertMeta.validaHasta.slice(0, 10)}
                      {verifiedCertMeta.algoritmo ? ` · ${verifiedCertMeta.algoritmo}` : ''}
                    </p>
                  </div>
                </div>

                {p12ModalError && (
                  <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-800">
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <span>{p12ModalError}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={signingInProgress}
                    onClick={() => {
                      setVerifiedCertMeta(null);
                      setP12Password('');
                      setP12ModalError(null);
                    }}
                    className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Cambiar clave
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={signingInProgress}
                      onClick={closeP12Modal}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={signingInProgress}
                      onClick={handleExecuteP12Sign}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-60 cursor-pointer"
                    >
                      <FileSignature className="w-3.5 h-3.5" />
                      <span>{signingInProgress ? 'Firmando PDF...' : 'Continuar y firmar comprobante PDF'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Signed PDF Preview Modal (Recibí Conforme / Documento Completo con 2 firmas) */}
      {previewModalPedido && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-4xl h-[85vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {previewModalMode === 'recibi'
                    ? `Recibí Conforme · ${previewModalPedido.numero_pedido}`
                    : `Entregué y Recibí Conforme (Doble Firma) · ${previewModalPedido.numero_pedido}`}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Recibí Conforme: <strong>{previewModalPedido.firma_titular || previewModalPedido.solicitante_nombre}</strong>
                  {previewModalMode === 'completa' && previewModalPedido.firma_entrega_titular
                    ? ` · Entregué Conforme: ${previewModalPedido.firma_entrega_titular}`
                    : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {previewModalPedido.tiene_firma_entrega && (
                  <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden text-xs">
                    <button
                      type="button"
                      onClick={() => handleViewSignedPdf(previewModalPedido, 'recibi')}
                      className={`px-2.5 py-1 font-medium cursor-pointer ${
                        previewModalMode === 'recibi'
                          ? 'bg-blue-900 text-white'
                          : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      Recibí Conforme
                    </button>
                    <button
                      type="button"
                      onClick={() => handleViewSignedPdf(previewModalPedido, 'completa')}
                      className={`px-2.5 py-1 font-medium cursor-pointer ${
                        previewModalMode === 'completa'
                          ? 'bg-emerald-700 text-white'
                          : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      PDF Completo (2 firmas)
                    </button>
                  </div>
                )}

                {canDispatch && !previewModalPedido.tiene_firma_entrega && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = previewModalPedido;
                      setPreviewModalPedido(null);
                      setPreviewModalBytes(null);
                      openAdminSignModal(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-950 rounded-lg cursor-pointer"
                  >
                    <FileSignature className="w-3.5 h-3.5" />
                    <span>Firmar Entregué Conforme</span>
                  </button>
                )}

                {previewModalBytes && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadBytesAsFile(
                        previewModalBytes,
                        previewModalMode === 'recibi'
                          ? `SOLICITUD_${previewModalPedido.numero_pedido}_RECIBI_CONFORME.pdf`
                          : previewModalPedido.pdf_firmado_nombre ||
                              `SOLICITUD_${previewModalPedido.numero_pedido}_FIRMADA.pdf`
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-blue-900 rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Descargar PDF</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPreviewModalPedido(null);
                    setPreviewModalBytes(null);
                  }}
                  className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden bg-slate-100">
              {loadingModalPdf ? (
                <div className="w-full h-full flex items-center justify-center text-xs text-slate-500">
                  Cargando PDF firmado...
                </div>
              ) : (
                previewModalBytes && (
                  <PdfCanvasViewer pdfBytes={previewModalBytes} heightClassName="h-full" />
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Administrator "Entregué Conforme" Second-Signature Modal */}
      {adminSignTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg max-h-[92vh] overflow-y-auto shadow-xl">
            <input
              ref={adminP12InputRef}
              type="file"
              accept=".p12,.pfx,application/x-pkcs12"
              onChange={handleAdminP12FileSelected}
              className="hidden"
            />
            <input
              ref={adminFirmaEcInputRef}
              type="file"
              accept=".pdf,application/pdf"
              onChange={handleAdminFirmaEcPdfSelected}
              className="hidden"
            />

            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2.5">
                <FileSignature className="w-4 h-4 text-blue-900" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Firma del Administrador · Entregué Conforme
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Pedido {adminSignTarget.numero_pedido} · Recibí Conforme:{' '}
                    {adminSignTarget.firma_titular || adminSignTarget.solicitante_nombre}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeAdminSignModal}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleExecuteAdminEntregueSign} className="p-6 space-y-4">
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-950">
                Tu firma electrónica se estampará en el campo <strong>Entregué Conforme</strong> dentro del mismo PDF,
                conservando intacta la firma del empleado en <strong>Recibí Conforme</strong>.
              </div>

              {adminSignError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-800">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{adminSignError}</span>
                </div>
              )}

              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-slate-800">Opción 1 · Firmar con certificado .p12 / .pfx</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => adminP12InputRef.current?.click()}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border cursor-pointer ${
                      adminPendingP12?.source === 'upload'
                        ? 'bg-blue-900 text-white border-blue-900'
                        : 'bg-white text-blue-900 border-blue-300 hover:bg-blue-50'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {adminPendingP12?.source === 'upload'
                        ? `Archivo: ${adminPendingP12.filename}`
                        : 'Subir certificado .p12 / .pfx'}
                    </span>
                  </button>
                </div>

                {adminPendingP12 && (
                  <div className="pt-1 space-y-2">
                    <label className="block text-xs font-medium text-slate-700">
                      Contraseña de tu certificado ({adminPendingP12.filename})
                    </label>
                    <input
                      type="password"
                      required
                      autoComplete="off"
                      value={adminP12Password}
                      onChange={(e) => {
                        setAdminP12Password(e.target.value);
                        if (adminSignError) setAdminSignError(null);
                      }}
                      placeholder="Ingresa la contraseña de tu firma electrónica"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                    />
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-200 space-y-2">
                <p className="text-xs font-semibold text-slate-800">
                  Opción 2 · Firmar con aplicación externa FirmaEC
                </p>
                <p className="text-[11px] text-slate-600">
                  Descarga el PDF con la firma del empleado (Recibí Conforme), agrega tu firma en FirmaEC en el recuadro{' '}
                  <strong>Entregué Conforme</strong> y sube el PDF resultante con ambas firmas.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const bytes = await apiFetchBytes(
                          `/api/pedidos/${adminSignTarget.id}/pdf-firmado?version=recibi`
                        );
                        downloadBytesAsFile(
                          bytes,
                          `SOLICITUD_${adminSignTarget.numero_pedido}_RECIBI_CONFORME.pdf`
                        );
                      } catch (err) {
                        setAdminSignError(
                          err instanceof Error ? err.message : 'No se pudo descargar el PDF del empleado.'
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Descargar PDF Recibí Conforme</span>
                  </button>
                  <button
                    type="button"
                    disabled={adminSigning}
                    onClick={() => adminFirmaEcInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-900 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg disabled:opacity-60 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{adminSigning ? 'Validando...' : 'Subir PDF firmado (2 firmas)'}</span>
                  </button>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  disabled={adminSigning}
                  onClick={closeAdminSignModal}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={adminSigning || !adminPendingP12 || !adminP12Password}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  <FileSignature className="w-3.5 h-3.5" />
                  <span>{adminSigning ? 'Estampando firma...' : 'Estampar Entregué Conforme'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Verify Cryptographic Integrity Modal */}
      {verifyTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Verificación de Firmas · {verifyTarget.numero_pedido}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setVerifyTarget(null);
                  setVerifyResult(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              {verifyingFirma || !verifyResult ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  Validando firmas criptográficas PKCS#7 y huella SHA-256 del documento...
                </div>
              ) : verifyResult.integrityOk ? (
                <div className="space-y-3">
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg flex items-start gap-2.5">
                    <BadgeCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                    <div className="text-xs text-emerald-950">
                      <p className="font-bold">
                        Documento auténtico e íntegro ({verifyResult.signatureCount ?? 1}{' '}
                        {(verifyResult.signatureCount ?? 1) === 1 ? 'firma válida' : 'firmas válidas'})
                      </p>
                      <p className="text-emerald-800 mt-0.5">
                        Todas las firmas PKCS#7 incrustadas son criptográficamente válidas y coinciden con el hash
                        SHA-256 registrado.
                      </p>
                    </div>
                  </div>

                  {verifyResult.signatures && verifyResult.signatures.length > 0 ? (
                    <div className="space-y-2.5">
                      {verifyResult.signatures.map((sig, idx) => (
                        <div
                          key={`${sig.index}-${sig.serie}`}
                          className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs space-y-1 text-slate-700"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-900">
                              {idx === 0
                                ? 'Firma #1 · Recibí Conforme (Solicitante)'
                                : idx === 1
                                  ? 'Firma #2 · Entregué Conforme (Administrador)'
                                  : `Firma #${sig.index}`}
                            </span>
                            <span className="text-[11px] font-semibold text-emerald-700">Válida PKCS#7</span>
                          </div>
                          <p>
                            <strong className="text-slate-900">Titular de la firma:</strong> {sig.titular || '—'}
                          </p>
                          <p className="font-mono text-[11px]">
                            <strong className="font-sans text-slate-900">Serie:</strong> {sig.serie || '—'}
                          </p>
                        </div>
                      ))}
                      <p className="font-mono break-all text-[11px] text-slate-600 px-1">
                        <strong className="font-sans text-xs text-slate-900">SHA-256 PDF final:</strong>{' '}
                        {verifyResult.pdfSha256}
                      </p>
                    </div>
                  ) : (
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs space-y-1.5 text-slate-700">
                      <p>
                        <strong className="text-slate-900">Titular de la firma:</strong> {verifyResult.titular}
                      </p>
                      <p className="font-mono">
                        <strong className="font-sans text-slate-900">Serie:</strong> {verifyResult.serie}
                      </p>
                      <p className="font-mono break-all text-[11px]">
                        <strong className="font-sans text-xs text-slate-900">SHA-256:</strong> {verifyResult.pdfSha256}
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
                  <div className="text-xs text-red-900">
                    <p className="font-bold">No se pudo verificar la integridad de las firmas</p>
                    <p className="mt-0.5">
                      {verifyResult.error || 'El documento fue alterado o alguna firma no es válida.'}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Audit Trail Modal */}
      {auditTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-blue-900" />
                <h3 className="text-base font-semibold text-slate-900">
                  Auditoría del Pedido · {auditTarget.numero_pedido}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setAuditTarget(null);
                  setAuditEvents([]);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 max-h-[65vh] overflow-y-auto space-y-3">
              {loadingAudit ? (
                <div className="py-8 text-center text-xs text-slate-500">Cargando registro de auditoría...</div>
              ) : auditEvents.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  No existen eventos de auditoría registrados para este pedido.
                </div>
              ) : (
                auditEvents.map((ev) => (
                  <div key={ev.id} className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-bold text-blue-900">{ev.accion}</span>
                      <span className="font-mono text-[11px] text-slate-500">{ev.creado_en}</span>
                    </div>
                    <p className="text-slate-700">{ev.detalle}</p>
                    <p className="text-[11px] text-slate-500">
                      Usuario: <strong className="text-slate-700">{ev.usuario_nombre}</strong>
                      {ev.pdf_sha256 ? ` · SHA-256: ${ev.pdf_sha256.slice(0, 16)}...` : ''}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Rechazar pedido {rejectTarget.numero_pedido}
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmReject} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Motivo del rechazo (mínimo 3 caracteres)
                </label>
                <textarea
                  rows={3}
                  required
                  minLength={3}
                  value={motivoRechazo}
                  onChange={(e) => setMotivoRechazo(e.target.value)}
                  placeholder="Indica la razón del rechazo para el solicitante"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={rejecting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg disabled:opacity-60 cursor-pointer"
                >
                  {rejecting ? 'Rechazando...' : 'Confirmar rechazo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
