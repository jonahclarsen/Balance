<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte'
  import OverlayModal from './OverlayModal.svelte'
  import { recoveryMatchesToSearchResults, searchBalanceState, type SearchResult } from './search'
  import { searchRecoveryHistory } from './store'
  import type { AppState } from './types'

  export let state: AppState
  export let initialQuery = ''
  export let onRememberQuery: (query: string) => void
  export let onClose: () => void
  export let onSelect: (result: SearchResult) => void

  const groups: { kind: SearchResult['kind']; label: string }[] = [
    { kind: 'note', label: 'Notes' },
    { kind: 'idea', label: 'Ideas' },
    { kind: 'project', label: 'Projects' },
    { kind: 'quiz', label: 'Quizzes' },
    { kind: 'list-template', label: 'Lists' },
    { kind: 'day-template', label: 'Day templates' },
    { kind: 'day', label: 'Saved days' },
    { kind: 'list', label: 'List History' },
    { kind: 'history', label: 'Earlier versions & removed items' },
  ]

  let searchInput: HTMLInputElement | null = null
  let query = initialQuery
  let debouncedQuery = initialQuery.trim()
  let debounceTimer: number | null = null
  let collapsedGroups = new Set<SearchResult['kind']>()
  let selectedIndex = 0
  let historyResults: SearchResult[] = []
  let historyPending = false
  let historySearchRequest = 0

  // Apart from the history results, which arrive later, so they don't repeat it.
  $: stateResults = debouncedQuery ? searchBalanceState(state, debouncedQuery) : []
  $: results = debouncedQuery ? [...stateResults, ...historyResults] : []
  $: groupedResults = groups
    .map((group) => ({ ...group, results: results.filter((result) => result.kind === group.kind) }))
    .filter((group) => group.results.length > 0)
  $: visibleResults = groupedResults
    .filter((group) => !collapsedGroups.has(group.kind))
    .flatMap((group) => group.results)
  $: resultIndexes = new Map(visibleResults.map((result, index) => [result, index]))
  $: selectedIndex = Math.min(selectedIndex, Math.max(0, visibleResults.length - 1))
  $: pending = query.trim() !== debouncedQuery || historyPending
  $: void updateHistorySearch(debouncedQuery)

  onMount(() => {
    // Selected, so typing starts a new search over one kept from a moment ago.
    void tick().then(() => {
      searchInput?.focus()
      searchInput?.select()
    })
  })

  onDestroy(() => {
    onRememberQuery(query)
    clearDebounce()
    historySearchRequest += 1
  })

  async function updateHistorySearch(value: string) {
    const request = ++historySearchRequest
    if (!value) {
      historyResults = []
      historyPending = false
      return
    }

    historyPending = true
    try {
      const matches = await searchRecoveryHistory(value)
      if (request === historySearchRequest) historyResults = recoveryMatchesToSearchResults(matches)
    } catch (error) {
      if (request === historySearchRequest) {
        historyResults = []
        console.error('Could not search saved history', error)
      }
    } finally {
      if (request === historySearchRequest) historyPending = false
    }
  }

  function updateQuery(value: string) {
    query = value
    clearDebounce()

    if (!query.trim()) {
      debouncedQuery = ''
      selectedIndex = 0
      return
    }

    debounceTimer = window.setTimeout(searchNow, 200)
  }

  function searchNow() {
    clearDebounce()
    debouncedQuery = query.trim()
    selectedIndex = 0
  }

  function clearDebounce() {
    if (debounceTimer === null) return
    window.clearTimeout(debounceTimer)
    debounceTimer = null
  }

  function toggleGroup(kind: SearchResult['kind']) {
    const next = new Set(collapsedGroups)
    if (next.has(kind)) next.delete(kind)
    else next.add(kind)
    collapsedGroups = next
    selectedIndex = 0
  }

  async function handleKeydown(event: KeyboardEvent) {
    if (event.isComposing) return
    // Enter just after typing opens a match for these words, not the last ones.
    if (event.key === 'Enter' && debounceTimer !== null) {
      event.preventDefault()
      searchNow()
      await tick()
    }
    if (visibleResults.length === 0) return

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      selectedIndex = (selectedIndex + (event.key === 'ArrowDown' ? 1 : -1) + visibleResults.length) % visibleResults.length
      void scrollSelectedResultIntoView()
      return
    }

    if (event.key === 'Enter') {
      event.preventDefault()
      onSelect(visibleResults[selectedIndex])
    }
  }

  async function scrollSelectedResultIntoView() {
    await tick()
    document.querySelector<HTMLElement>(`[data-search-result-index="${selectedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }
</script>

<OverlayModal title="Search" ariaLabel="Search Balance" z={80} {onClose}>
  <div class="search-modal">
    <div class="search-field">
      <span class="search-icon" aria-hidden="true">⌕</span>
      <input
        bind:this={searchInput}
        type="search"
        value={query}
        placeholder="Search everything"
        aria-label="Search everything"
        on:input={(event) => updateQuery(event.currentTarget.value)}
        on:keydown={handleKeydown}
      />
      {#if pending}<span class="search-pending" aria-live="polite">Searching…</span>{/if}
    </div>

    {#if !query.trim()}
      <div class="search-empty">
        <strong>Search everything in Balance.</strong>
      </div>
    {:else if !pending && results.length === 0}
      <div class="search-empty" role="status">
        <strong>No matches found</strong>
        <span>Try a different word, date, or phrase.</span>
      </div>
    {:else if results.length > 0}
      <div class="search-summary" aria-live="polite">
        {results.length} result{results.length === 1 ? '' : 's'}
      </div>
      <div class="search-results">
        {#each groupedResults as group}
          <section class="search-group" aria-labelledby={`search-group-${group.kind}`}>
            <h4 id={`search-group-${group.kind}`}>
              <button
                type="button"
                class="search-group-toggle"
                aria-expanded={!collapsedGroups.has(group.kind)}
                aria-controls={`search-group-results-${group.kind}`}
                on:click={() => toggleGroup(group.kind)}
              >
                <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" class:collapsed={collapsedGroups.has(group.kind)}>
                  <path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                {group.label} <span>{group.results.length}</span>
              </button>
            </h4>
            <div id={`search-group-results-${group.kind}`} class="search-group-results" hidden={collapsedGroups.has(group.kind)}>
              {#if !collapsedGroups.has(group.kind)}
                {#each group.results as result (result.kind + result.id)}
                  {@const resultIndex = resultIndexes.get(result) ?? -1}
                  <button
                    type="button"
                    class="search-result"
                    class:selected={selectedIndex === resultIndex}
                    data-search-result-index={resultIndex}
                    aria-label={`Open ${result.title}, ${result.meta}`}
                    on:mouseenter={() => (selectedIndex = resultIndex)}
                    on:click={() => onSelect(result)}
                  >
                    <span class="search-result-topline">
                      <strong>{result.title}</strong>
                      <span>{result.meta}</span>
                    </span>
                    <span class="search-preview">{result.preview}</span>
                  </button>
                {/each}
              {/if}
            </div>
          </section>
        {/each}
      </div>
    {/if}
  </div>
</OverlayModal>

<style>
  .search-modal {
    display: grid;
    gap: 14px;
  }

  .search-field {
    position: sticky;
    top: -18px;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -18px -18px 0;
    padding: 16px 18px 14px;
    border-bottom: 1px solid var(--line);
    background: var(--paper-strong);
  }

  .search-field input {
    width: 100%;
    padding-left: 34px;
    font-size: 16px;
  }

  .search-icon {
    position: absolute;
    left: 29px;
    color: var(--muted);
    font-size: 20px;
    pointer-events: none;
  }

  .search-pending {
    flex: 0 0 auto;
    color: var(--muted);
    font-size: 12px;
  }

  .search-empty {
    display: grid;
    justify-items: center;
    gap: 7px;
    padding: 44px 20px;
    color: var(--muted);
    text-align: center;
  }

  .search-empty strong {
    color: var(--ink);
  }

  .search-summary {
    color: var(--muted);
    font-size: 12px;
  }

  .search-results,
  .search-group,
  .search-group-results {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .search-group-results[hidden] {
    display: none;
  }

  .search-group h4 {
    margin: 0;
  }

  .search-group-toggle {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    padding: 3px 0;
    border: 0;
    background: transparent;
    text-align: left;
    color: var(--muted);
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .search-group-toggle svg {
    flex: 0 0 16px;
    width: 16px;
    height: 16px;
  }

  .search-group-toggle svg.collapsed {
    transform: rotate(-90deg);
  }

  .search-group-toggle span {
    display: inline-grid;
    min-width: 20px;
    min-height: 20px;
    place-items: center;
    border-radius: 999px;
    background: var(--active-nav);
    color: var(--accent-strong);
    font-size: 11px;
  }

  .search-result {
    display: block;
    width: 100%;
    padding: 11px 12px;
    text-align: left;
  }

  .search-result.selected {
    border-color: var(--accent);
    background: var(--active-nav);
  }

  .search-result-topline {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 14px;
  }

  .search-result-topline strong {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .search-result-topline > span {
    flex: 0 0 auto;
    color: var(--muted);
    font-size: 12px;
  }

  .search-preview {
    display: block;
    /* The ellipsized preview fills the row without sizing the modal to its text. */
    contain: inline-size;
    margin-top: 5px;
    overflow: hidden;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.35;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @media (max-width: 560px) {
    .search-result-topline {
      display: grid;
      gap: 3px;
    }

    .search-result-topline > span {
      white-space: normal;
    }
  }
</style>
