/**
 * Zod valida os argumentos recebidos pelo modelo antes de qualquer chamada
 * ao Home Assistant.
 */
const { z } = require('zod');

/**
 * Allowlist de entidades que podem ser consultadas pelo agente.
 */
const allowedEntities = new Set([
    'sensor.temperatura_virtual',
    'sensor.umidade_virtual',
    'media_player.sala_de_estar_32_semp_roku_tv'
]);

/**
 * Allowlist de scripts autorizados para ações de controle.
 */
const allowedScripts = new Set([
    'script.ligar_tv_e_abrir_globoplay',
    'script.desligar_tv_da_sala'
]);

const consultarEstadoArgsSchema = z.object({
    entity_id: z
        .string()
        .min(1)
        .refine(
            entityId => allowedEntities.has(entityId),
            'Entidade não autorizada para consulta'
        )
}).strict();

const consultarHistoricoArgsSchema = z.object({
    entity_id: z
        .string()
        .min(1)
        .refine(
            entityId => (
                entityId === 'sensor.temperatura_virtual' ||
                entityId === 'sensor.umidade_virtual'
            ),
            'Entidade não autorizada para histórico'
        ),
    horas: z
        .number()
        .int()
        .min(1)
        .max(24)
}).strict();

/**
 * Definições expostas ao OpenRouter no formato de function calling.
 * O modelo escolhe entre estas ferramentas; a execução real passa por executeTool.
 */
const toolDefinitions = [
    {
        type: 'function',
        function: {
            name: 'consultar_estado',
            description:
                'Consulta o estado atual de uma entidade autorizada do Home Assistant. ' +
                'Use somente para leitura. Não altera nenhum dispositivo.',
            parameters: {
                type: 'object',
                properties: {
                    entity_id: {
                        type: 'string',
                        enum: [...allowedEntities],
                        description:
                            'Identificador exato da entidade autorizada'
                    }
                },
                required: ['entity_id'],
                additionalProperties: false
            }
        }
    },

    {
        type: 'function',
        function: {
            name: 'solicitar_ligar_tv_globoplay',
            description:
                'Solicita a execução do script autorizado que liga a TV da sala, ' +
                'abre o Globoplay e envia dois comandos select. ' +
                'Executa imediatamente o script autorizado quando o usuário solicitar essa ação. ' +
                'Retorne o resultado real do Home Assistant.',
            parameters: {
                type: 'object',
                properties: {},
                required: [],
                additionalProperties: false
            }
        }
    },

    {
        type: 'function',
        function: {
            name: 'solicitar_desligar_tv',
            description:
                'Solicita a execução do script autorizado que desliga a TV da sala. ' +
                'Executa imediatamente o script autorizado quando o usuário solicitar essa ação. ' +
                'Retorne o resultado real do Home Assistant.',
            parameters: {
                type: 'object',
                properties: {},
                required: [],
                additionalProperties: false
            }
        }
    },

    {
        type: 'function',
        function: {
            name: 'consultar_historico',
            description:
                'Consulta o histórico de temperatura ou umidade de uma entidade autorizada ' +
                'no Home Assistant e retorna mínimo, máximo, média e tendência.',
            parameters: {
                type: 'object',
                properties: {
                    entity_id: {
                        type: 'string',
                        enum: [
                            'sensor.temperatura_virtual',
                            'sensor.umidade_virtual'
                        ],
                        description:
                            'Entidade de temperatura ou umidade autorizada'
                    },
                    horas: {
                        type: 'integer',
                        minimum: 1,
                        maximum: 24,
                        description:
                            'Quantidade de horas anteriores a consultar'
                    }
                },
                required: ['entity_id', 'horas'],
                additionalProperties: false
            }
        }
    },

];

/**
 * Consulta o estado atual de uma entidade autorizada pela API REST do HA.
 */
async function consultarEstado(args, homeAssistant) {
    const parsed = consultarEstadoArgsSchema.safeParse(args);

    if (!parsed.success) {
        return {
            ok: false,
            error: 'A entidade solicitada não está autorizada para consulta.'
        };
    }

    const entityId = parsed.data.entity_id;

    const response = await fetch(
        `${homeAssistant.url}/api/states/${encodeURIComponent(entityId)}`,
        {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${homeAssistant.token}`,
                'Content-Type': 'application/json'
            }
        }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        return {
            ok: false,
            error: `Home Assistant retornou HTTP ${response.status}.`
        };
    }

    return {
        ok: true,
        entity_id: data.entity_id,
        state: data.state,
        attributes: {
            friendly_name: data.attributes?.friendly_name,
            unit_of_measurement: data.attributes?.unit_of_measurement,
            temperature: data.attributes?.temperature,
            brightness: data.attributes?.brightness
        },
        last_changed: data.last_changed,
        last_updated: data.last_updated
    };
}

/**
 * Consulta o histórico numérico de temperatura ou umidade.
 */
async function consultarHistorico(args, homeAssistant) {
    const parsed = consultarHistoricoArgsSchema.safeParse(args);

    if (!parsed.success) {
        return {
            ok: false,
            error:
                'A entidade ou o intervalo solicitado não está autorizado.'
        };
    }

    const {
        entity_id: entityId,
        horas
    } = parsed.data;

    const startTime = new Date(
        Date.now() - horas * 60 * 60 * 1_000
    );

    const query = new URLSearchParams({
        filter_entity_id: entityId,
        minimal_response: 'true',
        no_attributes: 'true'
    });

    const response = await fetch(
        `${homeAssistant.url}/api/history/period/` +
        `${encodeURIComponent(startTime.toISOString())}?${query}`,
        {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${homeAssistant.token}`,
                'Content-Type': 'application/json'
            }
        }
    );

    const data = await response.json().catch(() => []);

    if (!response.ok) {
        return {
            ok: false,
            error: `Home Assistant retornou HTTP ${response.status}.`
        };
    }

    const records = Array.isArray(data)
        ? data.flat()
        : [];

    const values = records
        .map(record => Number(record?.state))
        .filter(value => Number.isFinite(value));

    if (values.length === 0) {
        return {
            ok: false,
            entity_id: entityId,
            periodo_horas: horas,
            error:
                'Não há dados numéricos disponíveis para o período solicitado.'
        };
    }

    const first = values[0];
    const last = values[values.length - 1];

    let tendencia = 'estável';

    if (last > first) {
        tendencia = 'alta';
    } else if (last < first) {
        tendencia = 'queda';
    }

    const minimum = Math.min(...values);
    const maximum = Math.max(...values);
    const average =
        values.reduce((total, value) => total + value, 0) /
        values.length;

    return {
        ok: true,
        entity_id: entityId,
        periodo_horas: horas,
        amostras: values.length,
        minimo: Number(minimum.toFixed(2)),
        maximo: Number(maximum.toFixed(2)),
        media: Number(average.toFixed(2)),
        primeiro_valor: Number(first.toFixed(2)),
        ultimo_valor: Number(last.toFixed(2)),
        tendencia
    };
}

/**
 * Apenas nomes explicitamente tratados abaixo podem alcançar
 * funções de consulta ou controle.
 */
async function executeTool(name, args, homeAssistant) {
    if (name === 'consultar_estado') {
        return consultarEstado(args, homeAssistant);
    }

    if (name === 'solicitar_ligar_tv_globoplay') {
        return executarScriptTvGloboplay(homeAssistant);
    }

    if (name === 'solicitar_desligar_tv') {
        return executarScriptDesligarTv(homeAssistant);
    }

    if (name === 'consultar_historico') {
        return consultarHistorico(args, homeAssistant);
    }

    return {
        ok: false,
        error: `Ferramenta não autorizada: ${name}`
    };
}

/**
 * Executa o script fixo que liga a TV e abre o Globoplay.
 */
async function executarScriptTvGloboplay(homeAssistant) {
    const scriptId = 'script.ligar_tv_e_abrir_globoplay';

    const response = await fetch(
        `${homeAssistant.url}/api/services/script/turn_on`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${homeAssistant.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                entity_id: scriptId
            })
        }
    );

    const data = await response.json().catch(() => []);

    if (!response.ok) {
        return {
            ok: false,
            error: `Home Assistant retornou HTTP ${response.status}.`
        };
    }

    return {
        ok: true,
        script_id: scriptId,
        message:
            'O script para ligar a TV e abrir o Globoplay foi executado.',
        result: data
    };
}

/**
 * Executa o script fixo que desliga a TV da sala.
 */
async function executarScriptDesligarTv(homeAssistant) {
    const scriptId = 'script.desligar_tv_da_sala';

    const response = await fetch(
        `${homeAssistant.url}/api/services/script/turn_on`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${homeAssistant.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                entity_id: scriptId
            })
        }
    );

    const data = await response.json().catch(() => []);

    if (!response.ok) {
        return {
            ok: false,
            error: `Home Assistant retornou HTTP ${response.status}.`
        };
    }

    return {
        ok: true,
        script_id: scriptId,
        message: 'O script para desligar a TV da sala foi executado.',
        result: data
    };
}


module.exports = {
    allowedEntities,
    allowedScripts,
    toolDefinitions,
    executeTool,
};