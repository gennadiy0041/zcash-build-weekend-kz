import boldUrl from '@expo-google-fonts/golos-text/600SemiBold/GolosText_600SemiBold.ttf?url';
import regularUrl from '@expo-google-fonts/golos-text/400Regular/GolosText_400Regular.ttf?url';
import { buildReportPdf } from '../../client/report-pdf.ts';
import type { RoundCover } from '../../client/report-pdf.ts';
import type { Report } from '../../protocol/verify.ts';

const load = async (url: string): Promise<ArrayBuffer> => (await fetch(url)).arrayBuffer();

/** Creates the report in this browser. The page loads this module only when somebody asks for a report. */
export async function reportPdf(reports: readonly Report[], cover?: RoundCover): Promise<Uint8Array<ArrayBuffer>> {
  const [regular, bold] = await Promise.all([load(regularUrl), load(boldUrl)]);
  return new Uint8Array(await buildReportPdf(reports, { regular, bold }, cover));
}
