import { useState } from 'react';
import { api } from './api';
import { Track } from './icons';

const blank = { name: '', roll: '', dept: '', year: 1, phone: '', email: '', password: '' };
const Field = ({ label, ...p }) => (
  <label className="field">{label}<input {...p} /></label>
);

export default function Auth({ onLogin, onAdminPortal }) {
  const [mode, setMode] = useState('login');
  const [f, setF] = useState(blank);
  const [err, setErr] = useState('');
  const on = k => e => setF({ ...f, [k]: e.target.value });

  const submit = async e => {
    e.preventDefault();
    setErr('');
    try {
      onLogin(await api.post(mode === 'login' ? '/auth/login' : '/auth/register', f));
    } catch (x) {
      setErr(x.message);
    }
  };

  return (
    <div className="auth">
      <aside className="poster">
        <strong className="display brand">CampusRide</strong>
        <div>
          <h1>Your seat between two campuses.</h1>
          <p>One pass covers every ride between Central Campus and Airport Campus. No fixed bus, first come, first seated.</p>
        </div>
        <div>
          <Track state="Travelling" />
          <div className="stations"><span>Central Campus</span><span>Airport Campus</span></div>
        </div>
      </aside>
      <main className="formside">
        <form className="form" onSubmit={submit}>
          <h2>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h2>
          {mode === 'register' && (
            <>
              <Field label="Full name" value={f.name} onChange={on('name')} required />
              <Field label="Roll number" value={f.roll} onChange={on('roll')} required />
              <Field label="Department" value={f.dept} onChange={on('dept')} />
              <label className="field">Year of study
                <select value={f.year} onChange={on('year')}>
                  {[1, 2, 3, 4].map(y => <option key={y} value={y}>Year {y}</option>)}
                </select>
              </label>
              <Field label="Phone" value={f.phone} onChange={on('phone')} />
            </>
          )}
          <Field label="Email" type="email" value={f.email} onChange={on('email')} required />
          <Field label="Password" type="password" value={f.password} onChange={on('password')} required />
          <p className="err" role="alert">{err}</p>
          <button className="btn">{mode === 'login' ? 'Log in' : 'Create account'}</button>
          <button type="button" className="btn ghost" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setErr(''); }}>
            {mode === 'login' ? 'New here? Create an account' : 'Already registered? Log in'}
          </button>
          <button type="button" className="link" onClick={onAdminPortal}>Administrator? Open the admin console</button>
        </form>
      </main>
    </div>
  );
}
