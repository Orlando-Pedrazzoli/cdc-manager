// 📄 src/models/_sem-indices-automaticos.ts
// =============================================================================
// Desempenho 2b (04/12/2026): os índices NUNCA são criados sozinhos.
// -----------------------------------------------------------------------------
// Por omissão, o Mongoose cria na base todos os índices declarados nos
// modelos assim que um processo se liga (autoIndex). Em produção isso
// acontecia a meio do dia, a partir de uma função da Vercel ou de qualquer
// script, sem simulação e sem garantia de terminar — e não substitui um
// índice que já exista com a mesma chave: o "um estorno por ato" ficou meses
// SIMPLES em produção, apesar de declarado único (encontrado por
// scripts/integracao/verificar-indices.ts).
//
// Regra: cada índice novo cria-se por script, com simulação, corrido à mão
// (como scripts/criar-indices-*.ts). Este módulo é importado por TODOS os
// modelos, por isso vale para a aplicação e para qualquer script que os use.
// Um script que precise mesmo de criar índices chama createIndex() / o
// syncIndexes() de forma explícita.
// =============================================================================

import mongoose from 'mongoose';

mongoose.set('autoIndex', false);

export const AUTO_INDEX_OFF = true;
