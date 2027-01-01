import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderLive, renderWithProviders } from '@/test/render';
import { get, mockApi, post } from '@/test/http';
import { ReadRoute } from './ReadRoute';
vi.mock('./BookReader', () => ({ BookReader: ({ format, unitId }: { format: string; unitId: string }) => <p>{format} reader {unitId}</p> }));
vi.mock('./ReaderScreen', () => ({ ReaderScreen: () => <p>page reader</p> }));
afterEach(() => vi.unstubAllGlobals());
const context = { work_id: 'w', track_id: 'second', formats: ['pdf', 'epub'] };
const details = { work: { id: 'w', content_type: 'book' }, follow: { following: false, language: null }, units: [{ id: 'u', formats: ['pdf', 'epub'] }] };
it('opens the downloaded PDF requested by its link even when EPUB is listed first', async () => {
  mockApi([get('/api/reader/units/u/context', context), get('/api/works/w', details)]);
  open('/read/u?work=w&track=second&format=pdf');
  expect(await screen.findByText('pdf reader u')).toBeInTheDocument();
});
function open(route: string) { return renderWithProviders(<Routes><Route path="/read/:unitId" element={<ReadRoute />} /></Routes>, { route }); }
it('resolves legacy unit-only links and loads the unit own track before selecting its reader', async () => {
  const calls = mockApi([get('/api/reader/units/u/context', context), get('/api/works/w', details)]);
  open('/read/u');
  expect(await screen.findByText('epub reader u')).toBeInTheDocument();
  expect(calls.some(call => call.url === '/api/works/w?track_id=second')).toBe(true);
});
it('shows an unavailable work error and a recovery link after a terminal 404', async () => {
  mockApi([get('/api/reader/units/u/context', context), { match: url => url.startsWith('/api/works/missing'), status: 404, payload: { error: { code: 'NOT_FOUND', message: 'Work missing' } } }]);
  open('/read/u?work=missing');
  expect(await screen.findByRole('alert')).toHaveTextContent('Work missing');
  expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  for (const link of screen.getAllByRole('link')) expect(link).toHaveAttribute('href', '/works/missing?track=second');
});
it('shows a missing-unit error instead of falling back to the page reader', async () => {
  mockApi([get('/api/reader/units/u/context', context), get('/api/works/w', { ...details, units: [] })]);
  open('/read/u?work=w&track=second');
  expect(await screen.findByRole('alert')).toHaveTextContent(/chapter/i);
  expect(screen.queryByText('page reader')).not.toBeInTheDocument();
});
it('opens a text unit in the Book Reader whether or not it is downloaded', async () => {
  mockApi([get('/api/reader/units/u/context', { ...context, formats: [], kind: 'text' }), get('/api/works/w', details)]);
  open('/read/u');
  expect(await screen.findByText('text reader u')).toBeInTheDocument();
  expect(screen.queryByText('page reader')).not.toBeInTheDocument();
});
it('opens a downloaded text unit as text', async () => {
  mockApi([get('/api/reader/units/u/context', { ...context, formats: ['text'], kind: 'text' }), get('/api/works/w', details)]);
  open('/read/u');
  expect(await screen.findByText('text reader u')).toBeInTheDocument();
});
it('asks for the Work once, alongside the unit context, when the link names its work and track', async () => {
  let answerContext: (() => void) | null = null;
  const urls: string[] = [];
  const json = (payload: unknown) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input.toString();
    urls.push(url);
    if (url.startsWith('/api/reader/units/u/context')) {
      await new Promise<void>(resolve => { answerContext = resolve; });
      return json({ ...context, formats: [], kind: 'images' });
    }
    return json(details);
  }));
  open('/read/u?work=w&track=second');
  // The Work is asked for while the unit's context is still on its way, not after it.
  await vi.waitFor(() => expect(urls.some(url => url.startsWith('/api/works/w'))).toBe(true));
  expect(answerContext).not.toBeNull();
  await act(async () => { answerContext!(); });
  expect(await screen.findByText('page reader')).toBeInTheDocument();
  expect(urls.filter(url => url.startsWith('/api/works/w'))).toHaveLength(1);
});
it('keeps image units in the page reader', async () => {
  mockApi([get('/api/reader/units/u/context', { ...context, formats: [], kind: 'images' }), get('/api/works/w', details)]);
  open('/read/u');
  expect(await screen.findByText('page reader')).toBeInTheDocument();
});

it('makes the new chapters of a followed work stop being new, once however many are read', async () => {
  const followed = { ...details, follow: { following: true, language: 'ar' }, units: [...details.units, { id: 'v', formats: ['epub'] }] };
  const calls = mockApi([get('/api/reader/units/u/context', context), get('/api/reader/units/v/context', context), get('/api/works/w', followed),
    post('/api/follows/w/seen', { marked: 1 })]);
  renderWithProviders(<><Link to="/read/v?work=w&track=second">next</Link><Routes><Route path="/read/:unitId" element={<ReadRoute />} /></Routes></>,
    { route: '/read/u?work=w&track=second' });
  expect(await screen.findByText(/reader u$/)).toBeInTheDocument();
  await userEvent.click(screen.getByText('next'));
  expect(await screen.findByText(/reader v$/)).toBeInTheDocument();
  expect(calls.filter(call => call.url.includes('/seen'))).toEqual([{ url: '/api/follows/w/seen?language=ar', method: 'POST', body: undefined }]);
});

describe('a book from a download-only source', () => {
  const needsFile = { ...context, formats: [], kind: 'download', download: { state: null, error: null } };
  function live(route = '/read/u?work=w&track=second', language: 'en' | 'ar' = 'en') {
    return renderLive(<Routes><Route path="/read/:unitId" element={<ReadRoute />} /></Routes>, { route, language });
  }
  it('asks for its file instead of opening the page reader', async () => {
    mockApi([get('/api/reader/units/u/context', needsFile), get('/api/works/w', details)]);
    live();
    expect(await screen.findByRole('button', { name: 'Download to read' })).toBeInTheDocument();
    expect(screen.queryByText('page reader')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the book' })).toHaveAttribute('href', '/works/w?track=second');
  });
  it('does not offer a new download for an archived source edition', async () => {
    const archived = { ...details, tracks: [{ id: 'second', kind: 'source', listing_id: null,
      availability: 'unavailable' }] };
    mockApi([get('/api/reader/units/u/context', needsFile), get('/api/works/w', archived)]);
    live();
    expect(await screen.findByRole('alert')).toHaveTextContent(/No longer at its source/i);
    expect(screen.queryByRole('button', { name: 'Download to read' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to the book' })).toHaveAttribute('href', '/works/w?track=second');
  });
  it('downloads on request and opens the Book Reader once the file is there', async () => {
    const contextRoute = get('/api/reader/units/u/context', needsFile);
    const calls = mockApi([contextRoute, get('/api/works/w', details), post('/api/downloads', { batch_id: 'b', queued: 1 })]);
    const { emit } = live();
    await userEvent.click(await screen.findByRole('button', { name: 'Download to read' }));
    expect(calls.find(call => call.method === 'POST')).toMatchObject({ url: '/api/downloads', body: { unit_ids: ['u'] } });
    contextRoute.payload = { ...needsFile, download: { state: 'DOWNLOADING', error: null } };
    act(() => { emit('download.job', { job_id: 'j', state: 'DOWNLOADING' }); });
    expect(await screen.findByText(/Downloading/)).toBeInTheDocument();
    contextRoute.payload = { ...context, formats: ['pdf'], kind: 'images' };
    act(() => { emit('download.job', { job_id: 'j', state: 'COMPLETED' }); });
    expect(await screen.findByText('pdf reader u')).toBeInTheDocument();
  });
  it('shows a failed download and lets it be tried again', async () => {
    mockApi([get('/api/reader/units/u/context', { ...needsFile, download: { state: 'FAILED', error: 'HTTP 503' } }),
             get('/api/works/w', details)]);
    live();
    expect(await screen.findByRole('alert')).toHaveTextContent('The download failed.');
    expect(screen.getByRole('button', { name: 'Try the download again' })).toBeInTheDocument();
  });
  it('speaks Arabic', async () => {
    mockApi([get('/api/reader/units/u/context', needsFile), get('/api/works/w', details)]);
    live('/read/u?work=w&track=second', 'ar');
    expect(await screen.findByRole('button', { name: 'نزِّل للقراءة' })).toBeInTheDocument();
  });
});
