import Link from 'next/link';
import { COMPANY_INFO } from '../lib/company';

type CompanyFooterProps = {
  linkColor?: string;
  textColor?: string;
  marginTop?: number;
};

export function CompanyFooter({
  linkColor = '#818cf8',
  textColor = '#64748b',
  marginTop = 10,
}: CompanyFooterProps) {
  return (
    <p
      style={{
        margin: `${marginTop}px 0 0`,
        fontSize: '11.5px',
        color: textColor,
        lineHeight: 1.5,
        textAlign: 'center',
      }}
    >
      Propiedad de {COMPANY_INFO.legalName} ·{' '}
      <Link href="/about" style={{ color: linkColor, textDecoration: 'none' }}>
        Sobre nosotros
      </Link>
    </p>
  );
}
