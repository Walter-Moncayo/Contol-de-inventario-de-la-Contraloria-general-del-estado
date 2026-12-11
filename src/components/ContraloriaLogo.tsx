import { useId } from 'react';

interface ContraloriaLogoProps {
  size?: number;
  className?: string;
}

export function ContraloriaLogo({ size = 40, className = '' }: ContraloriaLogoProps) {
  const uid = useId().replace(/:/g, '');
  const topArcId = `cge-top-arc-${uid}`;
  const bottomArcId = `cge-bottom-arc-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Logotipo Contraloría General del Estado"
      className={`shrink-0 ${className}`}
    >
      {/* Outer white medallion & double navy/royal blue rings */}
      <circle cx="60" cy="60" r="57" fill="#FFFFFF" stroke="#173A80" strokeWidth="3.5" />
      <circle cx="60" cy="60" r="41" fill="#173A80" stroke="#173A80" strokeWidth="1.5" />

      {/* Circular text paths */}
      <defs>
        <path id={topArcId} d="M 14,60 A 46,46 0 1,1 106,60" />
        <path id={bottomArcId} d="M 18,67 A 43,43 0 0,0 102,67" />
      </defs>

      <text
        fill="#173A80"
        fontSize="7.4"
        fontWeight="800"
        fontFamily="Arial, Helvetica, sans-serif"
        letterSpacing="0.5"
      >
        <textPath href={`#${topArcId}`} startOffset="50%" textAnchor="middle">
          CONTRALORÍA GENERAL DEL ESTADO
        </textPath>
      </text>

      <text
        fill="#173A80"
        fontSize="7.8"
        fontWeight="800"
        fontFamily="Arial, Helvetica, sans-serif"
        letterSpacing="1.6"
      >
        <textPath href={`#${bottomArcId}`} startOffset="50%" textAnchor="middle">
          ECUADOR
        </textPath>
      </text>

      {/* Gold institutional key emblem */}
      <g fill="#D9A72A">
        {/* Key bow (ring) */}
        <circle cx="42" cy="57" r="9.5" />
        <circle cx="42" cy="57" r="4.2" fill="#173A80" />
        {/* Key shaft */}
        <rect x="50" y="54" width="35" height="6" rx="1.2" />
        {/* Key collar */}
        <rect x="52" y="51.5" width="3.5" height="11" rx="1" />
        {/* Key teeth */}
        <rect x="72" y="60" width="4" height="7" rx="0.8" />
        <rect x="79" y="60" width="4" height="5.5" rx="0.8" />
        {/* Founding date ribbon */}
        <rect x="44" y="69.5" width="32" height="7.5" rx="2" fill="#E5B93C" />
      </g>

      <text
        x="60"
        y="75"
        textAnchor="middle"
        fill="#173A80"
        fontSize="5.4"
        fontWeight="800"
        fontFamily="Arial, Helvetica, sans-serif"
      >
        03-XII-1927
      </text>
    </svg>
  );
}
