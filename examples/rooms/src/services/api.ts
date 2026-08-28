export const fetchApi = ({
  path,
  method,
  data,
}: {
  path: string;
  method: 'POST' | 'PUT' | 'DELETE' | 'GET';
  data?: any;
}) => {
  let body;
  if (method === 'GET') {
    path += '?' + new URLSearchParams(data);
  } else {
    body = JSON.stringify(data || {});
  }
  return fetch(path, {
    method,
    body,
    headers: { 'Content-Type': 'application/json' },
  }).then(async (resp) => {
    const text = await resp.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!resp.ok) {
      const message =
        (data && (data.message || data.error)) || resp.statusText || `HTTP ${resp.status}`;
      throw new Error(`${resp.status}: ${message}`);
    }
    return data;
  });
};
