import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { Waves } from "lucide-react";

/** Shared public layout for the Researcher Portal. Deliberately has no Admin/Staff links. */
export default function ResearcherPortalShell({ title, children }: { title: string; children: ReactNode }) {
  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `rounded-md px-3 py-1.5 text-sm ${isActive ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"}`;
  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b bg-white">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2 px-4 py-3">
          <Link to="/researchers" className="flex items-center gap-2 font-medium text-slate-900">
            <Waves className="h-5 w-5 text-cyan-700" aria-hidden="true" />
            Puerto Princesa MPA Researcher Portal
          </Link>
          <nav aria-label="Researcher portal" className="flex flex-wrap items-center gap-1">
            <NavLink to="/researchers" end className={linkClass}>Portal</NavLink>
            <NavLink to="/researchers/request" className={linkClass}>Request access</NavLink>
            <NavLink to="/researchers/data" className={linkClass}>Download data</NavLink>
            <Link to="/" className="rounded-md px-3 py-1.5 text-sm text-slate-500 hover:bg-slate-100">Back to main site</Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="mb-6 text-2xl font-semibold text-slate-900">{title}</h1>
        {children}
      </main>
    </div>
  );
}
