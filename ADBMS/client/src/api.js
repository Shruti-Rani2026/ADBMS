const call = async (path, method = 'GET', body) => {
  const user = JSON.parse(sessionStorage.getItem('user') || 'null');
  const headers = { 'Content-Type': 'application/json' };
  if (user?.token) headers.Authorization = 'Bearer ' + user.token;
  const res = await fetch('/api' + path, {
    method,
    headers,
    cache: 'no-store',
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
};

export const api = {
  get: p => call(p),
  post: (p, b) => call(p, 'POST', b),
  put: (p, b) => call(p, 'PUT', b),
  del: p => call(p, 'DELETE')
};
