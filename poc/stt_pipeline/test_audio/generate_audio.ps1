$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech

$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
    16000, 
    [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, 
    [System.Speech.AudioFormat.AudioChannel]::Mono
)

$phrases = [ordered]@{
    "tc01_create_task.wav" = "Create a task to review chapter three with high priority";
    "tc02_schedule_block.wav" = "Block two hours of deep work starting at two PM today for writing my thesis";
    "tc03_check_calendar.wav" = "What does my schedule look like today";
    "tc04_urgent_task.wav" = "I need to submit my draft by next Friday it is urgent";
    "tc05_gym_session.wav" = "Schedule a forty five minute gym session at six PM today"
}

foreach ($key in $phrases.Keys) {
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $filepath = Join-Path $PWD $key
    $synth.SetOutputToWaveFile($filepath, $format)
    $synth.Speak($phrases[$key])
    $synth.Dispose()
    Write-Host "Generated $key"
}
