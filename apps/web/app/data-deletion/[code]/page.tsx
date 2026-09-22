'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { api } from '../../../lib/api';
export default function DeletionStatus() {
  const { code } = useParams<{ code: string }>();
  const [data, setData] = useState<any>();
  const [error, setError] = useState('');
  useEffect(() => {
    api(`/data-deletion/status/${code}`)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [code]);
  return (
    <main style={{ maxWidth: 620, margin: '80px auto', padding: 24 }}>
      <div className="card">
        <div className="eyebrow">Eliminación de datos</div>
        <h1>Estado de la solicitud</h1>
        {error ? (
          <div className="error">{error}</div>
        ) : (
          <>
            <p className="badge">{data?.status ?? 'Consultando…'}</p>
            <p className="muted">Código de confirmación: {code}</p>
            {data?.completedAt && (
              <p>
                Los datos asociados fueron eliminados el{' '}
                {new Date(data.completedAt).toLocaleString()}.
              </p>
            )}
          </>
        )}
      </div>
    </main>
  );
}
