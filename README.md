# Instagram Backup Manager

Ferramenta local (Node.js + Express, sem dependências de frontend) para organizar os
backups de mídia exportados do Instagram. O Instagram deixa você baixar uma cópia de todas
as suas fotos e vídeos, mas entrega tudo como uma pilha de pastas com nomes de arquivo
criptográficos (`17842109214036928.webp`) e, em contas grandes, dividido em vários arquivos
`.zip` separados. Este app junta vários desses exports numa única biblioteca navegável,
direto no seu disco — nada é enviado para a nuvem, nenhuma conta é necessária, e nenhum
arquivo é modificado além do que você pedir explicitamente (mover ou excluir).

Pensado para a tarefa real de "baixei meu backup do Instagram, e agora?": encontrar e remover
duplicados, separar o que é Stories (geralmente a maioria do volume) do que são Publicações de
verdade, e mover os arquivos que você quer guardar para um lugar organizado.

## Pré-requisitos

- **Node.js 18 ou superior** (testado com Node 24). Sem dependência de banco de dados ou
  serviço externo.
- **macOS** para os recursos que dependem do Finder: diálogo nativo de escolha de pasta e
  exclusão para a Lixeira (via `osascript`). Em outros sistemas operacionais o app funciona
  normalmente, mas esses dois recursos específicos têm fallback (veja [Funcionalidades](#funcionalidades)).
- Seus exports do Instagram já baixados e extraídos localmente (`.zip` descompactado).
  Obtenha o export em **Instagram → Configurações → Central de Contas → Suas informações e
  permissões → Baixar suas informações**.

## Como rodar

```bash
npm install
npm start
```

Abra `http://localhost:3210` no navegador. Na primeira execução a biblioteca estará vazia —
veja [Primeiros passos](#primeiros-passos) abaixo para configurar suas pastas de backup.

Para desenvolvimento, com reinício automático do servidor a cada alteração:

```bash
npm run dev
```

### Variáveis de ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `3210` | Porta onde o servidor escuta. |
| `HOST` | `127.0.0.1` | Endereço de bind. A API pode mover/apagar qualquer arquivo indexado, então só exponha na rede (`HOST=0.0.0.0`) se você entender o risco. |
| `BACKUP_PHOTOS_DIR` | `~/Documents/backup-fotos` | Pasta fixa usada pelo botão de atalho **Backup Fotos** (veja abaixo). Criada automaticamente se não existir. |
| `CONFIG_FILE` | `config.json` na raiz do projeto | Caminho do arquivo de configuração. Útil principalmente para testes isolados; raramente precisa ser alterado em uso normal. |

## Primeiros passos

1. Com o app aberto, clique em **⚙ Configurar pastas** na barra lateral.
2. Para cada backup do Instagram que você extraiu, informe um nome (livre, só para
   identificação) e o caminho completo da pasta — pode ser a pasta raiz do export
   (ex.: `/Users/voce/Downloads/instagram-seuusuario-2026-01-01-abc123`) ou diretamente a
   pasta `media` dentro dela; o app localiza a pasta `media` automaticamente se você apontar
   para a raiz.
3. Clique em **Escolher pasta** para usar o seletor nativo do macOS, ou cole/digite o
   caminho manualmente.
4. Exports grandes do Instagram costumam vir divididos em várias partes — use
   **+ Adicionar pasta** para incluir quantas partes você tiver (até 20 pastas no total).
5. Clique em **Salvar e indexar**. O app varre todas as pastas configuradas e monta a
   biblioteca unificada.

Alternativamente, copie `config.example.json` para `config.json` na raiz do projeto e edite
o arquivo diretamente — útil se você já sabe os caminhos de cor ou quer automatizar a
configuração.

## Funcionalidades

### Navegar e organizar a biblioteca

- **Biblioteca unificada**: todas as pastas de backup configuradas aparecem juntas numa
  única grade, com contagem de fotos/vídeos por pasta na barra lateral.
- **Filtros combináveis**: por tipo (Fotos/Vídeos), por pasta de backup, por categoria (veja
  abaixo), e busca por nome — todos combináveis entre si, mais ordenação (recentes, antigos,
  maiores, nome).
- **Categorias**: filtro por Publicações / Stories / Reels / Arquivados, derivado
  automaticamente da própria estrutura de pastas do export do Instagram (`media/posts`,
  `media/stories`, `media/reels`, `media/archived_posts`). Útil porque, na prática, Stories
  costumam ser a grande maioria do volume de um export e muitas vezes você só quer ver as
  Publicações de verdade.
- **Duplicados** (categoria em CATEGORIA): calcula hash SHA-256 (via streaming, sem carregar
  o arquivo inteiro na memória — importante para vídeos grandes) e mostra *só* os arquivos com
  conteúdo idêntico entre as pastas configuradas, todas as cópias de cada grupo. Combina com os
  outros filtros: use junto com **Fotos** ou **Vídeos** para ver só fotos duplicadas ou só vídeos
  duplicados, ou com pasta e busca. Clique de novo para desligar. O contador mostra "…" até os
  hashes serem calculados.
- **Ocultar duplicados**: toggle na barra de ferramentas que oculta as cópias mais antigas de
  cada grupo de duplicados — mantendo apenas a mais recente visível — e continua combinável com
  qualquer outro filtro ativo. Fica sem efeito enquanto a categoria **Duplicados** está ativa.

### Visualizar

- **Visualizador em tela cheia**: clique em qualquer item para abrir; navegue com as setas
  do teclado (← →) ou os botões laterais.
- **Avanço automático (slideshow)**: ao abrir um item, o visualizador avança sozinho para o
  próximo depois de 5 segundos (fotos) ou ao terminar a reprodução (vídeos — nunca corta um
  vídeo no meio nem espera além do necessário num vídeo curto). Use o botão ⏸/▶ no canto
  superior esquerdo do visualizador para pausar ou retomar o avanço automático a qualquer
  momento; o estado de pausa persiste mesmo navegando manualmente.

### Mover, fazer backup e excluir

- **Selecionar**: marque uma ou mais fotos/vídeos na grade (checkbox que aparece ao passar
  o mouse ou tocar) para habilitar a barra de ações.
- **Mover**: envia os arquivos selecionados para uma pasta de destino de sua escolha, via
  diálogo nativo do macOS ou digitando o caminho. O destino escolhido é lembrado e reutilizado
  automaticamente nas próximas vezes.
- **Backup Fotos**: atalho de um clique (na barra de seleção e também dentro do
  visualizador) que move os arquivos marcados direto para uma pasta fixa
  (`~/Documents/backup-fotos` por padrão, configurável via `BACKUP_PHOTOS_DIR`), sem
  diálogo nenhum — pensado para marcar rapidamente os "favoritos" que você quer guardar
  enquanto navega. A pasta é criada automaticamente na primeira vez.
- **Lixeira**: no macOS, excluir um arquivo pede ao Finder para movê-lo para a Lixeira do
  sistema (recuperável normalmente, como qualquer exclusão manual). Em outros sistemas
  operacionais a exclusão é permanente, já que não há uma Lixeira integrada disponível pela
  API do Node.

> O diálogo nativo de escolha de pasta e o envio para a Lixeira dependem do `osascript` do
> macOS. Em outros sistemas operacionais, digite os caminhos manualmente nas configurações;
> a exclusão continuará funcionando, mas sem o passo pela Lixeira.

### Desempenho

- A galeria renderiza inicialmente apenas 20 arquivos; ao aproximar-se do final da lista,
  mais 20 são adicionados automaticamente (via `IntersectionObserver`), o que mantém o app
  responsivo mesmo com bibliotecas de milhares de arquivos.
- Imagens usam `loading="lazy"` e `decoding="async"`; vídeos usam `preload="none"` e só
  recebem o `src` quando estão próximos da área visível — nenhum vídeo é carregado até ser
  necessário.
- A varredura de diretórios no servidor é paralela (não sequencial), e o cálculo de hash de
  duplicados usa streaming em vez de carregar arquivos inteiros na memória.

## Configuração (`config.json`)

```json
{
  "folders": [{ "name": "Backup 1", "path": "/caminho/para/instagram-usuario-parte1" }],
  "moveDestination": ""
}
```

- `folders`: até 20 pastas de backup, cada uma com `name` (livre) e `path` (pasta raiz do
  export ou a pasta `media` diretamente).
- `moveDestination`: última pasta usada no fluxo de **Mover**; reaproveitada automaticamente.

`config.json` é ignorado pelo git (contém caminhos e nome de usuário reais do seu Instagram);
use `config.example.json` como referência de formato caso precise recriá-lo.

## Testes

```bash
npm test              # executa a suíte via node --test
npm run test:coverage # cobertura de move-file.js, trash.js, server.js e move-destination.js
```

Veja `docs/testing/` para as evidências de TDD (RED/GREEN) de cada funcionalidade entregue.
