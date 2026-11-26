"use client";
/**
 * Small presentational pieces shared by merchant workspace pages.
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { Order, Review } from "@/lib/types";

export function Metric({ icon, tone, title, value, detail, accent = false }: { icon: ReactNode; tone: string; title: string; value: string; detail: string; accent?: boolean }) { return <div className="metric-card"><div className="metric-top"><span className={`metric-icon ${tone}`}>{icon}</span><ArrowUpRight size={16} className="metric-arrow" /></div><span className="metric-title">{title}</span><strong className="metric-value">{value}</strong><span className={`metric-detail ${accent ? "accent" : ""}`}>{accent && <span className="tiny-pulse" />}{detail}</span></div>; }
export function Empty({ icon, title, text, action }: { icon: ReactNode; title: string; text: string; action?: ReactNode }) { return <div className="empty-state"><span>{icon}</span><strong>{title}</strong><p>{text}</p>{action}</div>; }
export function AnalyticsTable({ title, subtitle, columns, rows, icon, emptyTitle, emptyText }: { title: string; subtitle: string; columns: string[]; rows: string[][]; icon: ReactNode; emptyTitle: string; emptyText: string }) {
  const grid = { gridTemplateColumns: `minmax(0,1fr) repeat(${Math.max(1, columns.length - 1)}, minmax(62px, 0.7fr))` } as CSSProperties;
  return <section className="panel item-report"><div className="section-heading"><div><h3>{title}</h3><p>{subtitle}</p></div><span className="settings-icon">{icon}</span></div>
    {rows.length ? <div className="item-report-table"><div className="analytics-head" style={grid}>{columns.map((column) => <span key={column}>{column}</span>)}</div>{rows.map((cells, index) => <div className="analytics-row" style={grid} key={`${cells[0]}-${index}`}>{cells.map((cell, cellIndex) => <span key={cellIndex}>{cell}</span>)}</div>)}</div> : <Empty icon={icon} title={emptyTitle} text={emptyText} />}
  </section>;
}
export function FeedbackReply({ order, busy, onSend }: { order: Order; busy: boolean; onSend: (order: Order, response: string) => Promise<void> }) {
  const [response, setResponse] = useState("");
  return <form className="feedback-reply" onSubmit={(event) => { event.preventDefault(); if (response.trim() && !busy) { const sent = response.trim(); void onSend(order, sent).then(() => setResponse("")); } }}>
    <label>Reply to this review<textarea maxLength={500} rows={3} required value={response} onChange={(event) => setResponse(event.target.value)} placeholder="Thank them, or explain what happened…" /></label>
    <button className="btn btn-primary" disabled={busy || !response.trim()}>{busy ? "Sending…" : "Send reply"}</button>
  </form>;
}
export function ReviewReply({ review, busy, onSend }: { review: Review; busy: boolean; onSend: (review: Review, response: string) => Promise<void> }) {
  const [response, setResponse] = useState("");
  return <form className="feedback-reply" onSubmit={(event) => { event.preventDefault(); if (response.trim() && !busy) { const sent = response.trim(); void onSend(review, sent).then(() => setResponse("")); } }}>
    <label>Reply to this review<textarea maxLength={500} rows={3} required value={response} onChange={(event) => setResponse(event.target.value)} placeholder="Thank them, or explain what happened…" /></label>
    <button className="btn btn-primary" disabled={busy || !response.trim()}>{busy ? "Sending…" : "Send reply"}</button>
  </form>;
}
