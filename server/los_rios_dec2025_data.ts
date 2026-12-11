import {
  buildLosRiosMonthItems,
  buildLosRiosSections,
  type LosRiosItemRecord,
  type LosRiosSectionRecord,
} from './los_rios_data.ts';
import type { MonthlyColHeaders } from './monthlyReportExcelService.ts';

export const LOS_RIOS_DEC2025_META: {
  periodo: string;
  tituloLinea1: string;
  tituloLinea2: string;
  tituloLinea3: string;
  fuentePdf: string;
  colHeaders: MonthlyColHeaders;
} = {
  periodo: '2025-12',
  tituloLinea1: 'DELEGACIÓN PROVINCIAL DE LOS RÍOS',
  tituloLinea2: 'EXISTENCIAS',
  tituloLinea3: 'SALDOS AL 31 DE DICIEMBRE DE 2025',
  fuentePdf: 'REPORTE_RESUMEN_DP_LOS_R_OS_diciembre_2025__Respaldo_de_la_ultima__cae8e8b7.pdf',
  colHeaders: {
    saldoAnterior: 'SALDO AL\n31 DE\nNOVIEMBRE\nDE 2025',
    ingresos: 'INGRESOS DEL\n01 DE\nDICIEMBRE AL\n31 DE\nDICIEMBRE DE\n2025',
    egresos: 'EGRESOS\nDEL 01 DE\nENERO AL 31\nDE\nDICIEMBRE\nDE 2025',
    saldoItemsFin: 'SALDO\nITEMS AL\n31 DE\nDICIEMBRE\nDE 2025',
    saldoContableFin: 'SALDO\nCONTABLE\nAL 31 DE\nDICIEMBRE\nDE 2025',
    consumo: 'CONSUMO\nDICIEMBRE\n2025',
  },
};

export const LOS_RIOS_DEC2025_SECTIONS: LosRiosSectionRecord[] = buildLosRiosSections({
  oficinaSaldoContable: 201.16,
  oficinaValorIngresos: 0,
  oficinaTotalValorContable: 201.16,
  aseoTieneTotal: true,
});

export const LOS_RIOS_DEC2025_ITEMS: LosRiosItemRecord[] = buildLosRiosMonthItems({
  includePapelHigienico: false,
});
