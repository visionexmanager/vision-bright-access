-- One-off: publish the public-domain books added by the library import, and
-- remove the eight placeholder books (invented authors, almost no text) that the
-- library was seeded with. The owner approved the removal on 2026-12-28.
--
-- The publish guard allows only a book's owner or an admin, and a migration is
-- neither, so it is off for this one statement. It is on again in the same
-- transaction and its rule does not change.

-- Arabic slugs written with a hamza were split by the first import.
UPDATE public.library_books SET slug = 'الأجنحة-المتكسرة' WHERE slug = 'الا-جنحة-المتكسرة';
UPDATE public.library_books SET slug = 'الأرواح-المتمردة' WHERE slug = 'الا-رواح-المتمردة';

ALTER TABLE public.library_books DISABLE TRIGGER library_books_guard_publish_transition;

UPDATE public.library_books SET publish_status = 'published'
WHERE publish_status = 'draft' AND is_free AND slug IN (
  'a-christmas-carol', 'a-tale-of-two-cities', 'aesops-fables', 'alices-adventures-in-wonderland',
  'around-the-world-in-eighty-days', 'autobiography-of-benjamin-franklin', 'black-beauty', 'dracula', 'emma',
  'frankenstein', 'great-expectations', 'grimms-fairy-tales', 'jane-eyre', 'meditations', 'peter-pan',
  'pride-and-prejudice', 'the-adventures-of-sherlock-holmes', 'the-art-of-war', 'the-count-of-monte-cristo',
  'the-hound-of-the-baskervilles', 'the-jungle-book', 'the-republic', 'the-time-machine', 'the-war-of-the-worlds',
  'the-wonderful-wizard-of-oz', 'through-the-looking-glass', 'treasure-island',
  'twenty-thousand-leagues-under-the-seas', 'walden', 'wuthering-heights',
  'الأجنحة-المتكسرة', 'الأرواح-المتمردة', 'دمعة-وابتسامة', 'طوق-الحمامة', 'كليلة-ودمنة'
);

ALTER TABLE public.library_books ENABLE TRIGGER library_books_guard_publish_transition;

DELETE FROM public.library_books b
WHERE b.id IN (
  'bc100000-0000-4000-8000-000000000001', 'bc100000-0000-4000-8000-000000000002',
  'bc100000-0000-4000-8000-000000000003', 'bc100000-0000-4000-8000-000000000004',
  'bc100000-0000-4000-8000-000000000005', 'bc100000-0000-4000-8000-000000000006',
  'bc100000-0000-4000-8000-000000000007', 'bc100000-0000-4000-8000-000000000008'
)
AND NOT EXISTS (SELECT 1 FROM public.library_purchases p WHERE p.book_id = b.id);

-- Their invented authors, now with no book left.
DELETE FROM public.library_authors a
WHERE a.name IN ('Priya Nandan', 'Dorian Kesh', 'Marcus Feyn', 'Lena Aldric')
  AND NOT EXISTS (SELECT 1 FROM public.library_books b WHERE b.author_id = a.id);
