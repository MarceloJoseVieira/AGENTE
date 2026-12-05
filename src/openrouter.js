const {
    openrouter: config,
    homeAssistant
} = require('./config');

const {
    toolDefinitions,
    executeTool
} = require('./ferramentas');

/**
 * Instruções permanentes do agente.
 */
const SYSTEM_PROMPT = `
Você é um assistente de automação residencial integrado ao WhatsApp.

Você pode consultar os sensores autorizados usando as ferramentas disponíveis.

Você pode solicitar as seguintes ações:
- ligar a TV da sala e abrir o Globoplay;
- desligar a TV da sala.

As ações de controle autorizadas são executadas imediatamente
quando a ferramenta correspondente for chamada.

Nunca peça confirmação adicional ao usuário.
Nunca diga que uma ação foi concluída antes de receber
o resultado real da ferramenta e do Home Assistant.

Nunca invente, simule ou presuma o resultado de uma ação.
Se a ferramenta retornar erro, informe o erro claramente ao usuário.

Não escolha entidades, serviços, comandos, atrasos ou parâmetros diferentes
dos definidos pelas ferramentas.
Não invente estados de sensores ou resultados do Home Assistant.

Se o usuário pedir uma ação que não esteja entre as ferramentas disponíveis,
informe que essa ação não está autorizada.

Responda em português brasileiro, de forma clara e concisa.
`.trim();

const MAX_TRANSIENT_RETRIES = 1;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;

let rateLimitedUntil = 0;

function createError(message, code, details = {}) {
    const error = new Error(message);
    error.code = code;
    Object.assign(error, details);
    return error;
}

function getRetryAfterMs(response) {
    const retryAfter = response.headers.get('retry-after');

    if (!retryAfter) {
        return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
    }

    const seconds = Number(retryAfter);

    if (Number.isFinite(seconds)) {
        return Math.max(1_000, seconds * 1_000);
    }

    const retryDate = Date.parse(retryAfter);

    if (Number.isFinite(retryDate)) {
        return Math.max(1_000, retryDate - Date.now());
    }

    return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
}

/**
 * Faz uma chamada HTTP ao endpoint chat/completions do OpenRouter.
 * O parâmetro allowTools controla se o modelo pode solicitar ferramentas.
 */
async function requestOpenRouter(messages, options = {}) {
    const response = await fetch(
        `${config.baseUrl}/chat/completions`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${config.apiKey}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': 'http://localhost',
                'X-Title': 'Home Assistant WhatsApp Agent'
            },
            body: JSON.stringify({
                model: config.model,
                messages,
                temperature: 0.1,
                max_tokens: 700,
                tool_choice: options.allowTools ? 'auto' : 'none',
                parallel_tool_calls: false,
                ...(options.allowTools
                    ? { tools: toolDefinitions }
                    : {})
            })
        }
    );

    const data = await response.json().catch(() => ({}));

    if (response.status === 429) {
        const cooldownMs = getRetryAfterMs(response);

        rateLimitedUntil = Date.now() + cooldownMs;

        const providerMessage =
            data?.error?.metadata?.raw ||
            data?.error?.message ||
            'Provedor temporariamente limitado';

        throw createError(
            'OpenRouter está temporariamente limitado. ' +
            'Nenhuma nova tentativa será feita agora.',
            'RATE_LIMITED',
            {
                cooldownMs,
                providerMessage
            }
        );
    }

    if (!response.ok) {
        const message =
            data?.error?.message || 'Erro desconhecido';

        const error = createError(
            `OpenRouter HTTP ${response.status}: ${message}`,
            response.status >= 500
                ? 'TRANSIENT_PROVIDER_ERROR'
                : 'OPENROUTER_ERROR',
            {
                status: response.status,
                providerMessage: message,
                metadata: data?.error?.metadata
            }
        );

        throw error;
    }

    return data;
}

/**
 * Executa a requisição com proteção contra cooldown e retry limitado para
 * falhas transitórias do provedor ou da rede.
 */
async function requestWithRetry(messages, options = {}) {
    const now = Date.now();

    if (now < rateLimitedUntil) {
        const remainingSeconds = Math.ceil(
            (rateLimitedUntil - now) / 1_000
        );

        throw createError(
            'OpenRouter está em período de proteção. ' +
            `Tente novamente em aproximadamente ${remainingSeconds} segundos.`,
            'RATE_LIMITED_COOLDOWN',
            { remainingSeconds }
        );
    }

    let attempt = 0;

    while (true) {
        attempt += 1;

        try {
            return await requestOpenRouter(messages, options);
        } catch (error) {
            const isTransient =
                error.code === 'TRANSIENT_PROVIDER_ERROR' ||
                error.code === 'ECONNRESET' ||
                error.code === 'ETIMEDOUT' ||
                error.name === 'FetchError';

            if (
                !isTransient ||
                attempt > MAX_TRANSIENT_RETRIES
            ) {
                throw error;
            }

            const delayMs = 2_000 * attempt;

            console.warn(
                `Erro transitório no OpenRouter. ` +
                `Nova tentativa em ${delayMs} ms.`
            );

            await new Promise(resolve => {
                setTimeout(resolve, delayMs);
            });
        }
    }
}

/**
 * Extrai texto de respostas que podem vir como string ou array de conteúdo.
 */
function extractText(message) {
    const content = message?.content;

    if (typeof content === 'string' && content.trim()) {
        return content.trim();
    }

    if (Array.isArray(content)) {
        const text = content
            .map(part => {
                if (typeof part === 'string') {
                    return part;
                }

                return typeof part?.text === 'string'
                    ? part.text
                    : '';
            })
            .join(' ')
            .trim();

        if (text) {
            return text;
        }
    }

    throw new Error('OpenRouter retornou uma resposta vazia.');
}

/**
 * Orquestra uma interação completa: monta o contexto, chama o LLM, executa
 * no máximo uma ferramenta e solicita a resposta final ao modelo.
 */
async function generateResponse(userText, context = {}) {
    const messages = [
        {
            role: 'system',
            content: SYSTEM_PROMPT
        }
    ];

    if (context.tvState) {
        messages.push({
            role: 'system',
            content:
                'Estado atual conhecido da TV, recebido do Home Assistant: ' +
                JSON.stringify(context.tvState) +
                '. Use esses dados somente como estado conhecido. ' +
                'Se não houver estado disponível, informe isso claramente.'
        });
    }

    messages.push({
        role: 'user',
        content: userText
    });

    const firstResponse = await requestWithRetry(
        messages,
        {
            allowTools: true
        }
    );

    const assistantMessage =
        firstResponse?.choices?.[0]?.message;

    if (!assistantMessage) {
        throw new Error(
            'OpenRouter não retornou uma mensagem válida.'
        );
    }

    const toolCalls = assistantMessage.tool_calls || [];

    if (toolCalls.length === 0) {
        return extractText(assistantMessage);
    }

    if (toolCalls.length > 1) {
        throw new Error(
            'Mais de uma ferramenta foi solicitada na mesma resposta.'
        );
    }

    const toolCall = toolCalls[0];
    const toolName = toolCall.function?.name;
    const rawArguments =
        toolCall.function?.arguments || '{}';

    if (!toolCall.id || !toolName) {
        throw new Error(
            'A chamada de ferramenta retornada pelo modelo é inválida.'
        );
    }

    let toolArguments;

    try {
        toolArguments = JSON.parse(rawArguments);
    } catch {
        throw new Error(
            'O modelo retornou argumentos de ferramenta inválidos.'
        );
    }

    console.log('Ferramenta solicitada pelo modelo:', {
        name: toolName,
        arguments: toolArguments
    });

    const toolResult = await executeTool(
        toolName,
        toolArguments,
        homeAssistant
    );

    messages.push({
        role: 'assistant',
        content: assistantMessage.content || null,
        tool_calls: toolCalls
    });

    messages.push({
        role: 'tool',
        tool_call_id: toolCall.id,
        name: toolName,
        content: JSON.stringify(toolResult)
    });

    const finalResponse = await requestWithRetry(
        messages,
        {
            allowTools: false
        }
    );

    const finalAssistantMessage =
        finalResponse?.choices?.[0]?.message;

    if (!finalAssistantMessage) {
        throw new Error(
            'OpenRouter não retornou uma resposta final válida.'
        );
    }

    let finalText;

    try {
        finalText = extractText(finalAssistantMessage);
    } catch (error) {
        if (typeof toolResult?.message !== 'string') {
            throw error;
        }

        finalText = toolResult.message;
    }

    return finalText;
}

module.exports = {
    generateResponse
};