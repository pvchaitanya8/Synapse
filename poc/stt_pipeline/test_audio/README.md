# Test Audio Files — Instructions

Record the following 5 sentences as WAV files and save them in this directory.

## Requirements
- Format: WAV (PCM, 16-bit)
- Sample rate: 16000 Hz (16kHz) — IMPORTANT: Whisper requires exactly 16kHz
- Channels: Mono (1 channel)
- Duration: Speak naturally, no need to rush

## Recording Tool
Use Audacity (free), or any voice recorder. 
Export as: WAV, 16000Hz, Mono, 16-bit PCM.

## Sentences to Record

Save each file with the exact filename shown:

1. `tc01_create_task.wav`
   "Create a task to review chapter three with high priority"

2. `tc02_schedule_block.wav`
   "Block two hours of deep work starting at two PM today for writing my thesis"

3. `tc03_check_calendar.wav`
   "What does my schedule look like today"

4. `tc04_urgent_task.wav`
   "I need to submit my draft by next Friday it is urgent"

5. `tc05_gym_session.wav`
   "Schedule a forty five minute gym session at six PM today"

## Alternative: Download Sample Audio

If you cannot record audio right now, download these pre-recorded samples
from the whisper.cpp test suite:
  https://github.com/ggml-org/whisper.cpp/raw/master/samples/jfk.wav

Then rename jfk.wav to any tc0X file to test the pipeline end-to-end.
Note: WER results will be inaccurate for renamed files, but latency
metrics will still be valid.
