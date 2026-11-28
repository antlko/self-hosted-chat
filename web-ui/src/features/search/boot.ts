/** Lazy chunk: builds the real service for the running engine. */
import { engine } from '../../app/state';
import { createEngineSearch } from '../../search/engine';
import type { SearchService } from '../../search/service';

let service: SearchService | null = null;
export function getEngineService(): SearchService {
  service ??= createEngineSearch(engine);
  return service;
}
