import { FileText, LockKeyhole, ShieldCheck } from 'lucide-react'

type Props = { cloudMode: boolean; signedIn: boolean }

export default function PrivacyPage({ cloudMode, signedIn }: Props) {
  return <section className="privacy-page">
    <header className="privacy-heading"><div><span className="eyebrow">PENNYWISE DATA GUIDE</span><h2>Privacy</h2><p>What Pennywise stores, where it is stored, and which outside services are currently configured.</p></div><ShieldCheck size={26}/></header>
    <div className="privacy-grid">
      <article className="panel privacy-card"><LockKeyhole size={20}/><h3>Expense and account data</h3>
        <p>{cloudMode && signedIn
          ? 'Personal expense details and budgets are stored in the database configured behind the Pennywise API. Server-side authorization restricts personal records to the signed-in account; this browser keeps an account-specific offline cache.'
          : cloudMode
            ? 'The Pennywise API is configured, but you are not signed in. Browser-local data remains in IndexedDB and is not shown as account data.'
            : 'The Pennywise API is not configured in this build. Personal expenses, budgets, app preferences, and receipt files stay in this browser’s IndexedDB and are not shared across devices.'}</p>
        <p>Business requests, memberships, imports, and approvals require a signed-in account. Business access is checked by the FastAPI backend on every request.</p>
      </article>
      <article className="panel privacy-card"><FileText size={20}/><h3>Receipt files</h3>
        <p>Receipt OCR runs in your browser. The extracted text is a suggestion and is not saved until you review and confirm the record.</p>
        <p>{cloudMode && signedIn
          ? 'After you confirm an expense, receipt files are uploaded to private backend storage and linked to the account record. During an outage, a file can remain in this browser and sync later; files are never made public.'
          : 'In browser-only mode, receipt files remain in IndexedDB on this device. Existing local receipts are not automatically copied to the server.'}</p>
      </article>
      <article className="panel privacy-card"><ShieldCheck size={20}/><h3>Bank statements and imports</h3>
        <p>Personal and business CSV rows are previewed, validated, and checked for duplicates before import. Confirmed rows are scoped to the signed-in account or selected business. Business reconciliation highlights possible matches for authorized review.</p>
        <p>No direct bank connection is configured. No bank credentials, bank OTPs, UPI PINs, or banking passwords are requested or stored. There is no banking connection to revoke in this build.</p>
      </article>
      <article className="panel privacy-card"><LockKeyhole size={20}/><h3>Outside services and controls</h3>
        <p>FastAPI handles authentication, authorization, configured database access, and private receipt downloads. Authenticated Server-Sent Events require PostgreSQL and are unavailable with SQLite. Tesseract.js downloads English OCR language data when needed. PDF.js renders PDFs in the browser. Ask Penny answers from saved data and does not use a connected AI service. Supabase is only a possible PostgreSQL host or legacy migration source; the application does not use Supabase Auth, Data API, Edge Functions, Realtime, or Storage.</p>
        <p>Business approval email delivery and invitations require server-side SMTP. Payment initiation, direct bank aggregation, and provider callbacks remain unavailable until a provider and verified adapter are configured. Clear browser data in Settings to remove this browser’s cache; it does not delete server records.</p>
      </article>
    </div>
  </section>
}
