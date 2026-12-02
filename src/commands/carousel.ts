import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { invokeFn } from '../api.js';
import { readConfig } from '../config.js';
import { output, fail } from '../output.js';

// The template carousel renderer (render-carousel-standalone): slides you wrote →
// branded PNGs at public URLs. Plain code, no model call. Use the URLs as the
// images of fill_slot / aca work done.
const THEMES = ['creator', 'editorial', 'noir', 'halftone', 'brutalist', 'spotlight'];

interface Slide { heading?: string; headline?: string; body?: string; type?: string }

export function registerCarousel(program: Command): void {
  const carousel = program.command('carousel').description('Template carousels: render slides you wrote into branded images');

  carousel
    .command('render')
    .description('Render slides (JSON file: [{ "heading": "…", "body": "…" }, …]) and print each slide URL in order')
    .requiredOption('--file <path>', 'Slides JSON: an array, or { "slides": [...] }')
    .option('--theme <theme>', `Theme: ${THEMES.join(', ')} (a format's carousel.carousel_template)`, 'creator')
    .option('--aspect <ratio>', 'portrait (4:5), square or story', 'portrait')
    .option('--brand-voice <id>', "Use this brand voice's colors")
    .option('--author <name>', 'Author name on the slides')
    .option('--handle <handle>', 'Author handle on the slides')
    .option('--organization <id>', 'Org (default: the active one)')
    .option('--json', 'Emit JSON')
    .action(async (opts: { file: string; theme: string; aspect: string; brandVoice?: string; author?: string; handle?: string; organization?: string; json?: boolean }) => {
      const organization_id = opts.organization || readConfig().active_org_id;
      if (!organization_id) fail('No active organization. Run `aca org switch <id>` or pass --organization.');
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(opts.file, 'utf8'));
      } catch {
        fail(`${opts.file} is not a readable JSON file`);
      }
      const slides = (Array.isArray(parsed) ? parsed : (parsed as { slides?: unknown })?.slides) as Slide[] | undefined;
      if (!Array.isArray(slides) || !slides.length) fail('The file needs an array of slides: [{ "heading": "…", "body": "…" }]');
      if (slides!.length > 20) fail('At most 20 slides');
      // A whole deck in one call runs past the edge worker's CPU limit (546), so render
      // SLIDES_PER_CALL slides per call, 3 calls at a time. Each call gets the full deck,
      // so numbering ("3/9") and the cover/CTA styling stay right.
      const SLIDES_PER_CALL = 2;
      const numbers = slides!.map((_, i) => i + 1);
      const batches: number[][] = [];
      for (let i = 0; i < numbers.length; i += SLIDES_PER_CALL) batches.push(numbers.slice(i, i + SLIDES_PER_CALL));
      const rendered: Array<{ slide_number: number; url: string }> = [];
      const renderBatch = async (batch: number[]) => {
        let lastError = 'Render failed';
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const result = await invokeFn<{ success: boolean; slides: Array<{ slide_number: number; url: string }>; error?: string }>('render-carousel-standalone', {
              organization_id,
              slides,
              render_slides: batch,
              template: opts.theme,
              aspect_ratio: opts.aspect,
              brand_voice_id: opts.brandVoice,
              author_name: opts.author,
              author_handle: opts.handle,
            });
            if (result.success) return rendered.push(...result.slides);
            lastError = result.error || lastError;
          } catch (e) {
            lastError = e instanceof Error ? e.message : String(e);
          }
        }
        fail(`Slides ${batch.join(', ')}: ${lastError}`);
      };
      for (let i = 0; i < batches.length; i += 3) await Promise.all(batches.slice(i, i + 3).map(renderBatch));
      const urls = rendered.sort((a, b) => a.slide_number - b.slide_number).map((s) => s.url);
      if (urls.length < slides!.length) console.error(`warning: ${slides!.length - urls.length} slide(s) failed to upload`);
      if (opts.json) return output({ images: urls }, { json: true });
      for (const u of urls) console.log(u);
    });
}
