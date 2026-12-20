import { BookOpen, Building2, CircleHelp, Copy, FileText, LockKeyhole, Mail, ScanLine } from 'lucide-react'
import { useState } from 'react'

type Props = { cloudMode: boolean }
const supportEmail = 'pennywiseapp2026@gmail.com'
const supportSubject = 'Pennywise support request'
const supportBody = 'Hello Pennywise support,\n\nI need help with:\n\nWhat I tried:\n\nThank you.'
const supportMailto = `mailto:${supportEmail}?subject=${encodeURIComponent(supportSubject)}&body=${encodeURIComponent(supportBody)}`

const sections = [
  { id: 'getting-started', label: 'Getting started', icon: BookOpen },
  { id: 'receipt-scanning', label: 'Receipt scanning', icon: ScanLine },
  { id: 'business-workflows', label: 'Business workflows', icon: Building2 },
  { id: 'account-sync', label: 'Account and sync', icon: LockKeyhole },
  { id: 'privacy-data', label: 'Privacy and data', icon: FileText },
  { id: 'troubleshooting', label: 'FAQs and troubleshooting', icon: CircleHelp },
  { id: 'contact-support', label: 'Contact support', icon: CircleHelp },
]

export default function HelpSupport({ cloudMode }: Props) {
  const [copyStatus, setCopyStatus] = useState('')
  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText(supportEmail)
      setCopyStatus('Email address copied.')
    } catch {
      setCopyStatus('Copy is unavailable here. Select and copy the email address above.')
    }
  }

  return <section className="help-page">
    <header className="help-intro">
      <div><span className="eyebrow">PENNYWISE GUIDE</span><p>Practical guidance for adding expenses, understanding your data, and resolving common issues.</p></div>
      <nav className="help-toc" aria-label="Help page sections">{sections.map(({ id, label, icon: Icon }) => <a key={id} href={`#${id}`}><Icon size={16}/><span>{label}</span></a>)}</nav>
    </header>

    <section className="panel help-card" id="getting-started">
      <div className="help-section-heading"><BookOpen size={19}/><h3>Getting started</h3></div>
      <ol className="help-steps">
        <li><b>Add an expense manually</b><span>Open Expenses, choose Add manually, enter the merchant, date, total, and category, then confirm the details to save.</span></li>
        <li><b>Scan a receipt</b><span>Choose Scan a receipt or drop a supported file. Review the OCR suggestions, correct any fields or items, check the confirmation box, and select Confirm and save.</span></li>
        <li><b>Set a category budget</b><span>Open Budgets, add a category and monthly limit, then save. Dashboard budget progress follows the selected date period and prorates monthly limits by the selected calendar days.</span></li>
        <li><b>View spending and insights</b><span>Use the Dashboard date filter for a month, year, or custom dates. Expenses has its own date and category filters. Insights shows saved-expense patterns such as month comparisons and possible recurring payments.</span></li>
      </ol>
    </section>

    <section className="panel help-card" id="receipt-scanning">
      <div className="help-section-heading"><ScanLine size={19}/><h3>Receipt scanning</h3></div>
      <p>Choose JPG/JPEG, PNG, WEBP, BMP, or PDF files up to 15 MB. PDFs may contain up to 20 pages. The app first tries selectable PDF text and otherwise uses English OCR on the PDF pages or image.</p>
      <ul className="help-list">
        <li>On a phone, tap Scan a receipt. If your browser’s file chooser offers Camera or Take photo, choose it and allow camera access when prompted. Camera availability depends on the browser and device; Pennywise does not open the camera directly.</li>
        <li>For blurry, rotated, incomplete, or incorrectly read receipts, take a sharper, well-lit photo, rotate or crop the file using your device, or enter the expense manually.</li>
        <li>OCR output is only a suggestion. Check and edit the merchant, date, amounts, quantities, and categories before confirming; nothing is saved until you confirm.</li>
        <li>If OCR cannot start, check your connection for the one-time English language-data download, then try again or add the expense manually.</li>
      </ul>
    </section>

    <section className="panel help-card" id="account-sync">
      <div className="help-section-heading"><LockKeyhole size={19}/><h3>Account and sync</h3></div>
      {cloudMode ? <p>This app is configured for the Pennywise FastAPI backend. Sign up or log in from the sign-in form. Use Forgot password? to request a reset email; server-side SMTP must be configured. To log out, open the profile menu. The connection banner reports API, live-update, and offline-sync status.</p> : <p>The FastAPI backend is not configured in this build, so Pennywise is in browser-local mode. Personal expenses and budgets continue to work, but account login, business features, server receipts, and cross-device sync require the API.</p>}
      <ul className="help-list">
        <li>When signed in, the database configured behind FastAPI is the source of truth for personal expenses, budgets, and business data. The browser keeps an account-specific IndexedDB cache and queues offline edits; version conflicts are shown instead of overwriting newer server data. PostgreSQL enables live updates; SQLite development mode does not. Date-format preferences and recurring-suggestion decisions stay in this browser.</li>
        <li>In browser-local mode, expenses, budgets, receipt files, preferences, and recurring-suggestion decisions are stored in this browser using IndexedDB. They do not sync to another browser or device.</li>
        <li>New backend tables are managed with Alembic. The previous Supabase schema is retained only as a read-only migration source; the frontend no longer connects to Supabase.</li>
        <li>Password-reset links return to the configured frontend origin. If you did not receive an email, ask the operator to check server-side SMTP settings. Never share a password or reset link.</li>
      </ul>
    </section>

    <section className="panel help-card" id="business-workflows">
      <div className="help-section-heading"><Building2 size={19}/><h3>Business workflows</h3></div>
      <p>Business features require a signed-in Pennywise API account. Business requests, imports, and reconciliation work with the configured database; PostgreSQL is required for live updates. Create a business to become its owner, then invite managers or employees using configured server-side email. Employees and managers can submit requests; only owners can approve or reject them.</p>
      <ul className="help-list">
        <li>Approval authorization uses a request-specific, hashed, single-use application code delivered to the owner’s email and a short-lived QR reference. Approval is unavailable until SMTP is configured. Never enter a bank-issued OTP, UPI PIN, or banking password.</li>
        <li>Signed-in users can preview and import personal bank-statement CSV files from Settings; business owners and managers can import business statements. No direct bank connection is configured. Review reconciliation findings and proposed links before resolving them.</li>
        <li>Reconciliation also highlights exact same-person request duplicates and amounts over three times the category median when there are at least three earlier approved requests. These are heuristics for human review, not conclusions.</li>
        <li>Payment initiation, provider callbacks, and direct bank aggregation are unavailable until a real provider and verified server-side adapter are configured. No payment success is simulated.</li>
      </ul>
    </section>

    <section className="panel help-card" id="privacy-data">
      <div className="help-section-heading"><FileText size={19}/><h3>Privacy and data</h3></div>
      <p>{cloudMode ? 'Personal expense details and budgets are held in the database configured for the Pennywise API. Confirmed receipt files are stored privately by the backend; browser preferences remain on this device.' : 'Expenses, budgets, receipt files, and browser preferences are held in IndexedDB on this device.'} Receipt OCR runs in your browser and nothing is saved before you confirm the reviewed fields.</p>
      <ul className="help-list">
        <li>To export expenses, open Settings and choose Download expense CSV. The app asks for confirmation; receipt files are not included. In cloud mode, wait until account data has loaded before exporting.</li>
        <li>To remove browser-stored data, open Settings and choose Clear browser data, then confirm. In local-only mode this clears browser expenses and budgets. In signed-in mode it removes this browser’s cache, queued changes, receipt copies, and preferences, but does not delete server records.</li>
        <li>There is no banking connection to revoke in this build. If a consent-based provider is configured later, revoke access using that provider’s consent settings.</li>
      </ul>
    </section>

    <section className="panel help-card" id="troubleshooting">
      <div className="help-section-heading"><CircleHelp size={19}/><h3>FAQs and troubleshooting</h3></div>
      <div className="help-faqs">
        <details><summary>OCR missed or misread receipt details. What should I do?</summary><p>Use a clearer, well-lit, upright image or a supported PDF, then review and edit every suggested field before saving. You can also add the expense manually.</p></details>
        <details><summary>Why is my expense not appearing?</summary><p>Check that you completed the review confirmation. In cloud mode, confirm you are signed into the account where it was saved and wait for the connection banner to verify data access. In local mode, use the same browser and device where the expense was saved. Check the Expenses page’s filters as well.</p></details>
        <details><summary>I did not receive a password reset or invitation email.</summary><p>Check your spam folder and ask the Pennywise operator to verify server-side SMTP settings. Never share your password, application approval code, or private reset link.</p></details>
        <details><summary>Why is account sync unavailable?</summary><p>Check that VITE_API_BASE_URL points to the FastAPI service, the backend is reachable, its database migrations have been applied, and CORS allows the exact frontend origin. Do not share access tokens, database URLs, or other credentials.</p></details>
      </div>
    </section>

    <section className="panel help-card help-contact" id="contact-support">
      <div className="help-section-heading"><CircleHelp size={19}/><h3>Contact support</h3></div>
      <p>Need a hand? Email us at <a className="help-contact-address" href={supportMailto}>{supportEmail}</a></p>
      <div className="help-contact-actions"><a className="primary-button help-email-button" href={supportMailto}><Mail size={17}/> Contact support</a><button className="secondary-button" type="button" onClick={() => void copyEmail()}><Copy size={16}/> Copy email address</button></div>
      <p className="help-copy-status" role="status" aria-live="polite">{copyStatus}</p>
      <p className="help-contact-reminder">Do not include passwords, API tokens, database URLs, or other secrets in your message.</p>
    </section>
  </section>
}
