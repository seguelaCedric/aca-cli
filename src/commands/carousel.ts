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
      const result = await invokeFn<{ success: boolean; slides: Array<{ slide_number: number; url: string }>; error?: string }>('render-carousel-standalone', {
        organization_id,
        slides,
        template: opts.theme,
        aspect_ratio: opts.aspect,
        brand_voice_id: opts.brandVoice,
        author_name: opts.author,
        author_handle: opts.handle,
      });
      if (!result.success) fail(result.error || 'Render failed');
      const urls = result.slides.sort((a, b) => a.slide_number - b.slide_number).map((s) => s.url);
      if (urls.length < slides!.length) console.error(`warning: ${slides!.length - urls.length} slide(s) failed to upload`);
      if (opts.json) return output({ images: urls }, { json: true });
      for (const u of urls) console.log(u);
    });
}
