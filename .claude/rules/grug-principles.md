# Grug Principles

1. **Complexity bad.** Complexity demon spirit enters through abstraction, cleverness and "just in case". Every line must earn its place.
2. **Say no.** The best code is code not written. Ask "do we need this?" before "how do we build this?". The spec's "No" list is binding.
3. **80/20.** Build the 20% that gives 80% of the value. Ship that, then see what is actually missing.
4. **Factor late.** Do not abstract until the same shape has appeared three times. Wrong abstraction costs more than duplication.
5. **Cut points.** Complexity hides behind narrow interfaces. Capture, read model, review store, sync, web app: five cut points, each with a small interface.
6. **Easy to debug.** Prefer the system you can reproduce, inspect and step through. Local, single process, plain data.
7. **Integration tests at the sweet spot.** Test through the cut points with real fixtures. Unit tests only where they earn their place.
8. **Log everything that matters.** Log at decision points: what was decided, why, and how long it took.
9. **No FOLD.** Fear of looking dumb is how complexity gets in. Ask the simple question. Say "I don't understand this".
10. **Chesterton's fence.** Do not remove what you do not understand. Find out why it is there first.
