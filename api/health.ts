export default function handler(
  _req: { method?: string },
  res: { status: (code: number) => any; json: (value: unknown) => void; setHeader?: (name: string, value: string) => void }
) {
  res.setHeader?.("Cache-Control", "no-store");
  return res.status(200).json({
    ok: true,
    service: "worldbite-snap-api",
    configured: Boolean(process.env.JARVIS_SNAP_URL && process.env.JARVIS_SNAP_TOKEN),
  });
}
