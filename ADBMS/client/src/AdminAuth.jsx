import { useState } from 'react';
import { api } from './api';
import { Track } from './icons';

const blank = { name: '', phone: '', email: '', password: '' };
const Field = ({ label, ...p }) => (
  <label className="field">{label}<input {...p} /></label>
);

export default function AdminAuth({ onLogin, onBack }) {
  const [mode, setMode] = useState('login');
  const [f, setF] = useState(blank);
  const [err, setErr] = useState('');
  const on = k => e => setF({ ...f, [k]: e.target.value });

  const submit = async e => {
    e.preventDefault();
    setErr('');
    try {
      onLogin(await api.post(mode === 'login' ? '/auth/admin/login' : '/auth/admin/register', f));
    } catch (x) {
      setErr(x.message);
    }
  };

  return (
    <div className="auth admin-auth">
      <aside className="poster">
        <strong className="display brand">CampusRide</strong>
        <div>
          <h1>Transport control room.</h1>
          <p>Manage every bus, driver and timetable in one place. Administrators sign in here.</p>
        </div>
        <div>
          <Track state="Ready" />
          <div className="stations"><span>Central Campus</span><span>Airport Campus</span></div>
        </div>
      </aside>
      <main className="formside">
        <form className="form" onSubmit={submit}>
          <span className="kicker">Administrator</span>
          <h2>{mode === 'login' ? 'Admin sign in' : 'Create admin account'}</h2>
          {mode === 'register' && (
            <>
              <Field label="Full name" value={f.name} onChange={on('name')} required />
              <Field label="Phone" value={f.phone} onChange={on('phone')} />
            </>
          )}
          <Field label="Email" type="email" value={f.email} onChange={on('email')} required />
          <Field label="Password" type="password" value={f.password} onChange={on('password')} required />
          <p className="err" role="alert">{err}</p>
          <button className="btn">{mode === 'login' ? 'Enter console' : 'Create admin account'}</button>
          <button type="button" className="btn ghost"
            onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setErr(''); }}>
            {mode === 'login' ? 'New administrator? Register' : 'Already an admin? Sign in'}
          </button>
          <button type="button" className="link" onClick={onBack}>Back to student login</button>
        </form>
      </main>
    </div>
  );
}
