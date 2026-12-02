import {
  Body,
  Container,
  Head,
  Html,
  Img,
  Link,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import type { ReactNode } from "react";

export interface MonitoringDigestEvent {
  rank: number;
  id: string;
  plainClass: string;
  subLabel: string | null;
  areaHa: number;
  tier: string;
  centroid: [number, number];
  link: string;
}

export interface MonitoringDigestThumb {
  cid: string;
  label: string;
}

export interface MonitoringDigestData {
  kind: "admin" | "authority";
  areaName: string;
  dateA: string;
  dateB: string;
  analysedPct: number | null;
  events: MonitoringDigestEvent[];
  thumbs: MonitoringDigestThumb[];
  dashboardUrl: string;
  notice: string;
  disclaimer: string;
}

const FONT = 'Arial, Helvetica, "Noto Sans Devanagari", "Nirmala UI", sans-serif';
const MONO = '"Courier New", Courier, monospace';

const C = {
  page: "#f1f5f9",
  surface: "#ffffff",
  band: "#0f172a",
  text: "#0f172a",
  muted: "#475569",
  border: "#e2e8f0",
  subtle: "#f8fafc",
  accent: "#1d4ed8",
  accentText: "#ffffff",
  notice: "#fef3c7",
  noticeText: "#78350f",
};

function text(size: number, color = C.text, extra?: React.CSSProperties): React.CSSProperties {
  return {
    margin: "0",
    fontSize: `${size}px`,
    lineHeight: "20px",
    color,
    fontFamily: FONT,
    ...extra,
  };
}

function noticeBox(message: string): ReactNode {
  return (
    <Section
      style={{
        backgroundColor: C.notice,
        border: `1px solid #fde68a`,
        borderRadius: "6px",
        padding: "10px 12px",
        margin: "0 0 16px 0",
      }}
    >
      <Text style={text(12, C.noticeText, { fontWeight: "bold" })}>{message}</Text>
    </Section>
  );
}

function cell(extra?: React.CSSProperties): React.CSSProperties {
  return {
    padding: "7px 6px",
    fontSize: "12px",
    color: C.text,
    borderBottom: `1px solid ${C.border}`,
    fontFamily: FONT,
    verticalAlign: "top",
    ...extra,
  };
}

export function MonitoringDigestEmail(data: MonitoringDigestData) {
  const title = data.kind === "authority" ? "Confirmed change alert" : "Urban change digest";
  return (
    <Html>
      <Head>
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
      </Head>
      <Preview>
        {`${title}: ${data.events.length} change candidate(s) in ${data.areaName}`}
      </Preview>
      <Body style={{ margin: 0, backgroundColor: C.page, padding: "24px 12px", fontFamily: FONT }}>
        <Container style={{ width: "600px", maxWidth: "100%", backgroundColor: C.surface, borderRadius: "8px", overflow: "hidden" }}>
          <Section style={{ backgroundColor: C.band, padding: "18px 20px" }}>
            <Text style={text(16, "#ffffff", { fontWeight: "bold" })}>
              {title} — {data.areaName}
            </Text>
            <Text style={text(12, "#cbd5e1", { marginTop: "4px" })}>
              Scene dates {data.dateA} → {data.dateB}
              {data.analysedPct !== null ? ` · ${data.analysedPct.toFixed(1)}% analysed` : ""}
            </Text>
          </Section>
          <Section style={{ padding: "18px 20px" }}>
            {noticeBox(data.notice)}

            {data.events.length === 0 ? (
              <Text style={text(13, C.muted)}>No change candidates met the digest rules for this run.</Text>
            ) : (
              <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={cell({ color: C.muted, fontSize: "11px" })}>#</th>
                    <th style={cell({ color: C.muted, fontSize: "11px" })}>Change</th>
                    <th style={cell({ color: C.muted, fontSize: "11px" })}>Area (ha)</th>
                    <th style={cell({ color: C.muted, fontSize: "11px" })}>Confidence</th>
                    <th style={cell({ color: C.muted, fontSize: "11px" })}>Coordinates</th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.map((event) => (
                    <tr key={event.id}>
                      <td style={cell({ fontFamily: MONO })}>{event.rank}</td>
                      <td style={cell()}>
                        <Link href={event.link} style={{ color: C.accent, textDecoration: "underline" }}>
                          {event.plainClass}
                        </Link>
                        {event.subLabel ? (
                          <Text style={text(11, C.muted, { marginTop: "2px" })}>{event.subLabel}</Text>
                        ) : null}
                      </td>
                      <td style={cell({ fontFamily: MONO })}>{event.areaHa.toFixed(2)}</td>
                      <td style={cell()}>{event.tier}</td>
                      <td style={cell({ fontFamily: MONO, fontSize: "11px" })}>
                        {event.centroid[1].toFixed(4)}N {event.centroid[0].toFixed(4)}E
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {data.thumbs.length > 0 && (
              <Section style={{ marginTop: "16px" }}>
                <Text style={text(12, C.muted, { fontWeight: "bold", marginBottom: "6px" })}>
                  Latest imagery (after)
                </Text>
                <table role="presentation" cellPadding={0} cellSpacing={0}>
                  <tbody>
                    <tr>
                      {data.thumbs.map((thumb) => (
                        <td key={thumb.cid} style={{ paddingRight: "8px", verticalAlign: "top" }}>
                          <Img
                            src={`cid:${thumb.cid}`}
                            alt={thumb.label}
                            width={180}
                            style={{ borderRadius: "4px", border: `1px solid ${C.border}`, display: "block" }}
                          />
                          <Text style={text(10, C.muted, { marginTop: "3px", width: "180px" })}>{thumb.label}</Text>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </Section>
            )}

            <Section style={{ marginTop: "18px" }}>
              <Link
                href={data.dashboardUrl}
                style={{
                  display: "inline-block",
                  backgroundColor: C.accent,
                  color: C.accentText,
                  padding: "10px 16px",
                  borderRadius: "6px",
                  fontSize: "13px",
                  fontWeight: "bold",
                  fontFamily: FONT,
                  textDecoration: "none",
                }}
              >
                Open the monitoring dashboard
              </Link>
            </Section>

            <Text style={text(11, C.muted, { marginTop: "16px" })}>{data.disclaimer}</Text>
            <Section style={{ marginTop: "14px" }}>{noticeBox(data.notice)}</Section>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

export default MonitoringDigestEmail;
