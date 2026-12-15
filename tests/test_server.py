"""Exercise the WAV scoring adapter without downloading the speech model."""
import io
import unittest
import wave
from contextlib import redirect_stderr
from types import SimpleNamespace
from unittest.mock import Mock

from pronunciada import SentenceResult, WordResult

from server import PracticeApp


class WordClipsTest(unittest.TestCase):
    def setUp(self):
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            wav.writeframes(bytes(32000))
        self.audio = buf.getvalue()
        self.scorer = Mock()
        self.app = PracticeApp(scorer_factory=lambda lang: self.scorer)
        self.words = [WordResult("it", .8, .1, .15), WordResult("is", .7, .2, .4)]
        self.scorer.score.return_value = SentenceResult("en", "it is", .75, .5, self.words)
        self.timing = SimpleNamespace(fits=True, words=[
            SimpleNamespace(text="it", found=True, clip_start=.05, clip_end=.45, clip_words=(0, 1)),
            SimpleNamespace(text="is", found=True, clip_start=.17, clip_end=.45, clip_words=(1, 1)),
        ])
        self.scorer.timings.return_value = self.timing

    def score(self):
        return self.app.native(self.audio, "audio/wav", {"text": ["it is"], "lang": ["en"]})

    def test_attaches_playback_ranges_without_changing_scores_or_alignment(self):
        result = self.score()
        self.scorer.timings.assert_called_once_with(self.audio, "it is")
        self.assertEqual(result["prob"], .75)
        word = result["words"][0]
        self.assertEqual((word["start"], word["end"]), (.1, .15))
        self.assertEqual((word["clip_start"], word["clip_end"], word["clip_words"]), (.05, .45, (0, 1)))

    def test_missing_and_omitted_words_do_not_get_clips(self):
        self.timing.words[0].found = False
        self.words[1].omitted = True
        self.assertTrue(all("clip_start" not in w for w in self.score()["words"]))
        self.words[0].omitted = True
        self.score()
        self.scorer.timings.assert_called_once()

    def test_unreliable_or_failed_timings_leave_a_usable_score(self):
        self.timing.fits = False
        self.assertNotIn("clip_start", self.score()["words"][0])
        self.timing.fits = True
        self.timing.words.reverse()
        self.assertNotIn("clip_start", self.score()["words"][0])
        self.scorer.timings.side_effect = ValueError("private sentence")
        with redirect_stderr(io.StringIO()) as log:
            self.assertEqual(self.score()["prob"], .75)
        self.assertNotIn("private sentence", log.getvalue())
