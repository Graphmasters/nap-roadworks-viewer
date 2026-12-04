/// <reference types="node" />
// Helpers for the tests of the app that run in a DOM (happy-dom, set with `@vitest-environment` in
// the test file). This file holds no tests.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyseDatex, sourceFromBytes, type AnalysisResult } from '../../src/index'

/** The analysis of a document, as the worker returns it. */
export function analyse(xml: string, fileName = 'feed.xml'): Promise<AnalysisResult> {
  return analyseDatex(sourceFromBytes(xml), { fileName })
}

/** The body of app/index.html without its scripts: the page as it is when main.ts starts. */
export function pageBody(): string {
  const html = readFileSync(join(__dirname, '..', '..', 'app', 'index.html'), 'utf8')
  const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1]
  if (body === undefined) throw new Error('app/index.html has no body')
  return body.replace(/<script[\s\S]*?<\/script>/g, '')
}

/** Resolves after `ms` milliseconds; by default after the next turn of the event loop. */
export const wait = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** A promise that the test settles by hand. */
export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * Records the listeners that code adds to `window` and `document`. `release()` removes them again.
 * main.ts adds its listeners there when it is imported, and it is imported anew for each test: the
 * listeners of the test before must not answer the events of the next one.
 */
export function trackListeners(): { release(): void } {
  const added: Array<[EventTarget, string, EventListenerOrEventListenerObject]> = []
  const restore: Array<() => void> = []
  for (const target of [window, document] as EventTarget[]) {
    const original = target.addEventListener
    target.addEventListener = function (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
      if (listener) added.push([target, type, listener])
      original.call(target, type, listener, options)
    } as EventTarget['addEventListener']
    restore.push(() => {
      target.addEventListener = original
    })
  }
  return {
    release() {
      for (const [target, type, listener] of added) target.removeEventListener(type, listener)
      for (const undo of restore) undo()
    },
  }
}
