// Finto servizio Anthropic per i test: risponde in streaming con un mockup minimo.
const http = require('http');
let lastBody = null;
http.createServer((req, res) => {
  if (req.url === '/__last') { res.end(JSON.stringify(lastBody)); return; }
  let s = ''; req.on('data', c => s += c); req.on('end', () => {
    lastBody = { key: req.headers['x-api-key'], ver: req.headers['anthropic-version'], body: JSON.parse(s) };
    if (req.headers['x-api-key'] === 'sk-ant-bad') { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } })); }
    if (req.headers['x-api-key'] === 'sk-ant-nocredit') { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'Your credit balance is too low' } })); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const ev = (o) => res.write('event: x\ndata: ' + JSON.stringify(o) + '\n\n');
    ev({ type: 'message_start', message: { usage: { input_tokens: 4321 } } });
    const trunc = req.headers['x-api-key'] === 'sk-ant-trunc';
    const html = '<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test</title></head><body><h1>Mockup di prova</h1><a href="tel:+390572444639">Chiama</a><p>Orari [orari: da confermare]</p><a href="#" data-soon>Servizi</a>' + (trunc ? '' : '</body></html>');
    for (let i = 0; i < html.length; i += 40) ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: html.slice(i, i + 40) } });
    if (!trunc) ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: '\n<<<NOTE>>>\n**Il mockup**\nProva.\n**Da verificare**\n- Orari mancanti\n- Foto non viste' } });
    ev({ type: 'message_delta', delta: { stop_reason: trunc ? 'max_tokens' : 'end_turn' }, usage: { output_tokens: 777 } });
    ev({ type: 'message_stop' });
    res.end();
  });
}).listen(9911);
