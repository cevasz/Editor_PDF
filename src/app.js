import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import tipografia from './tipografia/LiberationSans-Regular.ttf?url';
import './editor.css';

GlobalWorkerOptions.workerSrc = worker;

const $ = id => document.getElementById(id);
const fuentes = new Map();
const historial = [];
const restauraciones = [];
const miniaturas = new Map();
let paginas = [];
let seleccion;
let modo = '';
let zoom = null;
let ocupado = false;
let sinExportar = false;
let agregar = false;
let arrastrada;
let vista;
let trazado;
let turnoRender = 0;
let turnoMiniaturas = 0;
let renderActual;
let nombre = 'documento';
const giro = (base, ajuste) => ((base + ajuste) % 360 + 360) % 360;
const paginaActual = () => paginas.find(pagina => pagina.id === seleccion);
const posicionActual = () => paginas.findIndex(pagina => pagina.id === seleccion);

function estado(mensaje, error = false) {
    $('estado').textContent = mensaje;
    $('estado').classList.toggle('error', error);
}

function boton(texto, clase = '') {
    const elemento = document.createElement('button');
    elemento.type = 'button';
    elemento.textContent = texto;
    elemento.className = clase;
    return elemento;
}

function cambiar(operacion) {
    historial.push(structuredClone({paginas, seleccion}));
    if (historial.length > 60) historial.shift();
    restauraciones.length = 0;
    sinExportar = true;
    operacion();
    actualizar();
}

function recuperar(origen, destino) {
    if (!origen.length || ocupado) return;
    destino.push(structuredClone({paginas, seleccion}));
    ({paginas, seleccion} = origen.pop());
    sinExportar = true;
    actualizar();
}

function seleccionar(id) {
    if (id === seleccion) return;
    seleccion = id;
    $('lienzo').scrollTop = 0;
    actualizar();
}

function mover(origen, destino) {
    if (origen < 0 || destino < 0 || destino >= paginas.length || origen === destino) return;
    cambiar(() => {
        const [pagina] = paginas.splice(origen, 1);
        paginas.splice(destino, 0, pagina);
        seleccion = pagina.id;
    });
}

function actualizarControles() {
    const hay = paginas.length > 0;
    const indice = posicionActual();
    const pagina = paginaActual();
    $('inicio').hidden = hay;
    $('herramientas').hidden = !hay;
    $('opciones').hidden = !hay;
    $('hoja').hidden = !hay;
    $('cantidad').textContent = String(paginas.length);
    $('posicion').textContent = (indice + 1) + ' / ' + paginas.length;
    $('anterior').disabled = indice < 1;
    $('siguiente').disabled = indice >= paginas.length - 1;
    $('subir').disabled = indice < 1;
    $('bajar').disabled = indice >= paginas.length - 1;
    $('quitar').disabled = paginas.length < 2;
    $('deshacer').disabled = !historial.length || ocupado;
    $('rehacer').disabled = !restauraciones.length || ocupado;
    $('exportar').disabled = !hay || ocupado;
    $('abrir').disabled = ocupado;
    $('elegir').disabled = ocupado;
    $('agregar').disabled = !hay || ocupado;
    $('ajustar').textContent = zoom === null ? 'Ajustar' : Math.round(zoom * 100) + '%';
    $('anotaciones').replaceChildren(...(pagina?.notas ?? []).map((nota, i) => {
        const item = document.createElement('li');
        const etiqueta = document.createElement('span');
        etiqueta.textContent = nota.tipo === 'texto' ? nota.valor : 'Área resaltada';
        etiqueta.title = etiqueta.textContent;
        const quitar = boton('×', 'peligro');
        quitar.setAttribute('aria-label', 'Quitar anotación ' + (i + 1));
        quitar.addEventListener('click', () => cambiar(() => pagina.notas.splice(i, 1)));
        item.append(etiqueta, quitar);
        return item;
    }));
}

async function generarMiniatura(pagina) {
    const clave = pagina.fuente + ':' + pagina.numero + ':' + pagina.rotacion;
    if (!miniaturas.has(clave)) {
        miniaturas.set(clave, (async () => {
            const modelo = await fuentes.get(pagina.fuente).pdf.getPage(pagina.numero);
            const rotacion = giro(modelo.rotate, pagina.rotacion);
            const dimensiones = modelo.getViewport({scale: 1, rotation: rotacion});
            const viewport = modelo.getViewport({scale: 92 / Math.max(dimensiones.width, dimensiones.height), rotation: rotacion});
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            await modelo.render({canvas, viewport}).promise;
            return canvas.toDataURL('image/png');
        })());
    }
    return miniaturas.get(clave);
}

function actualizarMiniaturas() {
    const turno = ++turnoMiniaturas;
    const pendientes = [];
    $('miniaturas').replaceChildren(...paginas.map((pagina, indice) => {
        const li = document.createElement('li');
        const tarjeta = boton('Página ' + (indice + 1));
        if (pagina.id === seleccion) tarjeta.setAttribute('aria-current', 'page');
        tarjeta.draggable = true;
        tarjeta.addEventListener('click', () => seleccionar(pagina.id));
        tarjeta.addEventListener('dragstart', evento => {
            arrastrada = pagina.id;
            evento.dataTransfer.setData('text/plain', pagina.id);
            evento.dataTransfer.effectAllowed = 'move';
        });
        tarjeta.addEventListener('dragend', () => {
            arrastrada = undefined;
            for (const objetivo of $('miniaturas').querySelectorAll('.destino')) objetivo.classList.remove('destino');
        });
        tarjeta.addEventListener('dragover', evento => {
            if (!arrastrada) return;
            evento.preventDefault();
            tarjeta.classList.add('destino');
        });
        tarjeta.addEventListener('dragleave', () => tarjeta.classList.remove('destino'));
        tarjeta.addEventListener('drop', evento => {
            if (!arrastrada) return;
            evento.preventDefault();
            tarjeta.classList.remove('destino');
            mover(paginas.findIndex(item => item.id === arrastrada), indice);
            arrastrada = undefined;
        });
        pendientes.push([pagina, tarjeta]);
        li.append(tarjeta);
        return li;
    }));
    void (async () => {
        for (const [pagina, tarjeta] of pendientes) {
            if (turno !== turnoMiniaturas) return;
            try {
                const src = await generarMiniatura(pagina);
                if (turno !== turnoMiniaturas) return;
                const img = document.createElement('img');
                img.alt = '';
                img.src = src;
                tarjeta.prepend(img);
            } catch {
                // El nombre de la página sigue disponible si falla la miniatura.
            }
        }
    })();
}

function dibujarNotas() {
    if (!vista) return;
    const {canvas, viewport, densidad, id} = vista;
    const pagina = paginaActual();
    if (!pagina || id !== pagina.id) return;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(densidad, 0, 0, densidad, 0, 0);
    ctx.clearRect(0, 0, viewport.width, viewport.height);
    for (const nota of pagina.notas) {
        const [x, y] = viewport.convertToViewportPoint(nota.x, nota.y);
        if (nota.tipo === 'texto') {
            const [x2, y2] = viewport.convertToViewportPoint(
                nota.x + Math.cos(nota.angulo), nota.y + Math.sin(nota.angulo)
            );
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(Math.atan2(y2 - y, x2 - x));
            ctx.font = nota.tamano * viewport.scale + 'px Arial, sans-serif';
            ctx.fillStyle = '#1a3441';
            ctx.fillText(nota.valor, 0, 0);
            ctx.restore();
        } else {
            const [x2, y2] = viewport.convertToViewportPoint(nota.x + nota.ancho, nota.y + nota.alto);
            ctx.fillStyle = 'rgba(255,214,68,.38)';
            ctx.fillRect(Math.min(x, x2), Math.min(y, y2), Math.abs(x - x2), Math.abs(y - y2));
        }
    }
    if (trazado) {
        ctx.fillStyle = 'rgba(255,214,68,.38)';
        ctx.fillRect(trazado.x, trazado.y, trazado.finX - trazado.x, trazado.finY - trazado.y);
    }
}

async function renderizar() {
    const turno = ++turnoRender;
    const pagina = paginaActual();
    vista = undefined;
    trazado = undefined;
    renderActual?.cancel();
    if (!pagina) {
        $('hoja').replaceChildren();
        return;
    }
    try {
        const modelo = await fuentes.get(pagina.fuente).pdf.getPage(pagina.numero);
        if (turno !== turnoRender) return;
        const rotacion = giro(modelo.rotate, pagina.rotacion);
        const medidas = modelo.getViewport({scale: 1, rotation: rotacion});
        const espacio = Math.max(170, $('lienzo').clientWidth - 45);
        const escala = zoom ?? Math.min(1.6, espacio / medidas.width, 980 / medidas.width);
        const viewport = modelo.getViewport({scale: escala, rotation: rotacion});
        const densidad = Math.min(devicePixelRatio || 1, 2, 4500 / Math.max(viewport.width, viewport.height));
        const preparar = () => {
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(viewport.width * densidad);
            canvas.height = Math.ceil(viewport.height * densidad);
            canvas.style.width = viewport.width + 'px';
            canvas.style.height = viewport.height + 'px';
            return canvas;
        };
        const fondo = preparar();
        fondo.setAttribute('aria-label', 'Vista previa de la página ' + (posicionActual() + 1));
        const tarea = modelo.render({canvas: fondo, viewport, transform: [densidad, 0, 0, densidad, 0, 0]});
        renderActual = tarea;
        await tarea.promise;
        if (turno !== turnoRender) return;
        const canvas = preparar();
        canvas.setAttribute('aria-hidden', 'true');
        vista = {id: pagina.id, canvas, viewport, densidad};
        $('hoja').replaceChildren(fondo, canvas);
        configurarLienzo();
        dibujarNotas();
    } catch (error) {
        if (turno === turnoRender && error.name !== 'RenderingCancelledException') {
            estado('No se pudo mostrar la página seleccionada.', true);
        }
    }
}

function configurarLienzo() {
    if (vista) vista.canvas.classList.toggle('anotar', Boolean(modo));
    $('texto').setAttribute('aria-pressed', String(modo === 'texto'));
    $('resaltar').setAttribute('aria-pressed', String(modo === 'resaltar'));
    $('opciones-texto').hidden = modo !== 'texto';
    $('instruccion').hidden = !modo;
    $('instruccion').textContent = modo === 'texto'
        ? 'Escribe una nota y pulsa en la página para colocarla.'
        : 'Arrastra sobre la página para marcar un área.';
}

function actualizar() {
    actualizarControles();
    actualizarMiniaturas();
    configurarLienzo();
    void renderizar();
}

function elegir(esAdicion) {
    if (ocupado) return;
    agregar = esAdicion;
    $('archivo').value = '';
    $('archivo').click();
}

async function abrir(archivos, anexar) {
    if (!archivos.length || ocupado) return;
    ocupado = true;
    actualizarControles();
    estado('Abriendo archivos…');
    const nuevas = [];
    const abiertos = [];
    const fallos = [];
    for (const archivo of archivos) {
        try {
            const datos = new Uint8Array(await archivo.arrayBuffer());
            const pdf = await getDocument({data: datos.slice(), isEvalSupported: false}).promise;
            const fuente = crypto.randomUUID();
            fuentes.set(fuente, {datos, pdf});
            for (let numero = 1; numero <= pdf.numPages; numero++) {
                nuevas.push({fuente, numero, id: crypto.randomUUID(), rotacion: 0, notas: []});
            }
            abiertos.push(archivo.name);
        } catch (error) {
            console.error(archivo.name, error);
            fallos.push(archivo.name);
        }
    }
    ocupado = false;
    if (nuevas.length) {
        if (anexar && paginas.length) {
            cambiar(() => {
                paginas.push(...nuevas);
                seleccion = nuevas[0].id;
            });
        } else {
            for (const [id, fuente] of fuentes) {
                if (!nuevas.some(pagina => pagina.fuente === id)) {
                    void fuente.pdf.destroy();
                    fuentes.delete(id);
                }
            }
            miniaturas.clear();
            paginas = nuevas;
            historial.length = 0;
            sinExportar = false;
            restauraciones.length = 0;
            zoom = null;
            modo = '';
            nombre = abiertos[0].replace(/\.pdf$/i, '');
            seleccion = nuevas[0].id;
            actualizar();
        }
    }
    actualizarControles();
    estado(fallos.length ? 'No pude abrir: ' + fallos.join(', ') + '. El archivo puede estar protegido o dañado.'
        : paginas.length + ' páginas listas para editar.', fallos.length > 0);
}

function coordenadas(evento) {
    const rect = vista.canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(rect.width, evento.clientX - rect.left)),
        Math.max(0, Math.min(rect.height, evento.clientY - rect.top))];
}

$('hoja').addEventListener('pointerdown', evento => {
    if (ocupado || !vista || evento.target !== vista.canvas || !modo || evento.button !== 0) return;
    const [x, y] = coordenadas(evento);
    if (modo === 'resaltar') {
        trazado = {x, y, finX: x, finY: y, pointer: evento.pointerId};
        vista.canvas.setPointerCapture(evento.pointerId);
        return;
    }
    const valor = $('contenido').value.trim().replace(/\s+/g, ' ');
    if (!valor) {
        estado('Escribe el texto de la nota antes de colocarla.', true);
        $('contenido').focus();
        return;
    }
    const tamano = Math.min(72, Math.max(8, Number($('tamano').value) || 16));
    const [px, py] = vista.viewport.convertToPdfPoint(x, y);
    const [px2, py2] = vista.viewport.convertToPdfPoint(x + 1, y);
    cambiar(() => paginaActual().notas.push({tipo: 'texto', valor, tamano, x: px, y: py,
        angulo: Math.atan2(py2 - py, px2 - px)}));
    estado('Nota añadida.');
});

$('hoja').addEventListener('pointermove', evento => {
    if (!trazado || trazado.pointer !== evento.pointerId || !vista) return;
    [trazado.finX, trazado.finY] = coordenadas(evento);
    dibujarNotas();
});

$('hoja').addEventListener('pointerup', evento => {
    if (!trazado || trazado.pointer !== evento.pointerId || !vista) return;
    const {x, y} = trazado;
    const [finX, finY] = coordenadas(evento);
    const {viewport} = vista;
    trazado = undefined;
    if (Math.abs(finX - x) < 4 || Math.abs(finY - y) < 4) {
        dibujarNotas();
        return;
    }
    const a = viewport.convertToPdfPoint(x, y);
    const b = viewport.convertToPdfPoint(finX, finY);
    cambiar(() => paginaActual().notas.push({tipo: 'resaltado', x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]),
        ancho: Math.abs(a[0] - b[0]), alto: Math.abs(a[1] - b[1])}));
    estado('Área resaltada.');
});

$('hoja').addEventListener('pointercancel', () => {
    trazado = undefined;
    dibujarNotas();
});

async function exportar() {
    if (!paginas.length || ocupado) return;
    const paginasExportadas = structuredClone(paginas);
    ocupado = true;
    sinExportar = false;
    actualizarControles();
    estado('Preparando el PDF…');
    try {
        const salida = await PDFDocument.create();
        salida.setTitle(nombre + ' · editado');
        let fuenteTexto;
        if (paginasExportadas.some(pagina => pagina.notas.some(nota => nota.tipo === 'texto'))) {
            salida.registerFontkit(fontkit);
            fuenteTexto = await salida.embedFont(await (await fetch(tipografia)).arrayBuffer(), {subset: true});
        }
        const originales = new Map();
        for (const pagina of paginasExportadas) {
            if (!originales.has(pagina.fuente)) {
                originales.set(pagina.fuente, await PDFDocument.load(fuentes.get(pagina.fuente).datos));
            }
            const [copia] = await salida.copyPages(originales.get(pagina.fuente), [pagina.numero - 1]);
            copia.setRotation(degrees(giro(copia.getRotation().angle, pagina.rotacion)));
            for (const nota of pagina.notas) {
                if (nota.tipo === 'texto') {
                    copia.drawText(nota.valor, {x: nota.x, y: nota.y, size: nota.tamano, font: fuenteTexto,
                        rotate: degrees(nota.angulo * 180 / Math.PI), color: rgb(.10, .20, .25)});
                } else {
                    copia.drawRectangle({x: nota.x, y: nota.y, width: nota.ancho, height: nota.alto,
                        color: rgb(1, .84, .27), opacity: .38});
                }
            }
            salida.addPage(copia);
        }
        const url = URL.createObjectURL(new Blob([await salida.save()], {type: 'application/pdf'}));
        const link = document.createElement('a');
        link.href = url;
        link.download = nombre + '-editado.pdf';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 20000);
        estado('Copia exportada con ' + paginasExportadas.length + ' páginas.');
    } catch (error) {
        console.error(error);
        sinExportar = true;
        estado('No pude exportar el PDF. Comprueba si los originales admiten edición.', true);
    } finally {
        ocupado = false;
        actualizarControles();
    }
}

$('abrir').onclick = () => elegir(false);
$('elegir').onclick = () => elegir(false);
$('agregar').onclick = () => elegir(true);
$('archivo').onchange = () => void abrir([...$('archivo').files], agregar);
$('exportar').onclick = () => void exportar();
$('anterior').onclick = () => seleccionar(paginas[posicionActual() - 1].id);
$('siguiente').onclick = () => seleccionar(paginas[posicionActual() + 1].id);
$('deshacer').onclick = () => recuperar(historial, restauraciones);
$('rehacer').onclick = () => recuperar(restauraciones, historial);
$('subir').onclick = () => mover(posicionActual(), posicionActual() - 1);
$('bajar').onclick = () => mover(posicionActual(), posicionActual() + 1);
$('girar').onclick = () => cambiar(() => { paginaActual().rotacion += 90; });
$('quitar').onclick = () => {
    if (paginas.length < 2) return;
    cambiar(() => {
        const indice = posicionActual();
        paginas.splice(indice, 1);
        seleccion = paginas[Math.min(indice, paginas.length - 1)].id;
    });
    estado('Página eliminada. Puedes recuperarla con Deshacer.');
};
for (const [id, herramienta] of [['texto', 'texto'], ['resaltar', 'resaltar']]) {
    $(id).onclick = () => {
        modo = modo === herramienta ? '' : herramienta;
        configurarLienzo();
        if (modo === 'texto') $('contenido').focus();
    };
}
function cambiarZoom(valor) {
    zoom = valor;
    actualizarControles();
    void renderizar();
}
$('alejar').onclick = () => cambiarZoom(Math.max(.25, (zoom ?? vista?.viewport.scale ?? 1) / 1.2));
$('acercar').onclick = () => cambiarZoom(Math.min(3, (zoom ?? vista?.viewport.scale ?? 1) * 1.2));
$('ajustar').onclick = () => cambiarZoom(null);
window.addEventListener('beforeunload', evento => { if (sinExportar) evento.preventDefault(); });
window.addEventListener('resize', () => { if (zoom === null) void renderizar(); });
window.addEventListener('keydown', evento => {
    if (evento.key === 'Escape' && modo) {
        modo = '';
        configurarLienzo();
    }
    if (evento.target.matches('input,textarea') || !(evento.ctrlKey || evento.metaKey) || evento.key.toLowerCase() !== 'z') return;
    evento.preventDefault();
    if (evento.shiftKey) recuperar(restauraciones, historial);
    else recuperar(historial, restauraciones);
});
for (const tipo of ['dragenter', 'dragover']) {
    $('lienzo').addEventListener(tipo, evento => {
        if (!evento.dataTransfer.types.includes('Files')) return;
        evento.preventDefault();
        $('lienzo').classList.add('arrastrando');
    });
}
$('lienzo').addEventListener('dragleave', evento => {
    if (!$('lienzo').contains(evento.relatedTarget)) $('lienzo').classList.remove('arrastrando');
});
$('lienzo').addEventListener('drop', evento => {
    if (!evento.dataTransfer.files.length) return;
    evento.preventDefault();
    $('lienzo').classList.remove('arrastrando');
    void abrir([...evento.dataTransfer.files], paginas.length > 0);
});
actualizarControles();
