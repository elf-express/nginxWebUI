package com.cym.utils;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.OpenOption;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * E-723：把主檔與同目錄 conf.d 的子檔寫到磁碟，替換與還原共用。
 * 順序是「逐一換上子檔 → 換上主檔 → 刪掉 conf.d 裡不在清單的項目」，所以主檔引用的子檔不會短暫消失；
 * 每個檔都先寫到暫時檔再原子改名換上，讀取者只會讀到完整的舊內容或完整的新內容。
 * 例外是主檔換不上去時退回直接覆寫，見 {@link #replaceMain}。
 * 失敗時不復原已換上的檔，只刪掉自己的暫時檔。這裡不取任何鎖。
 */
public class ConfDirWriter {
	private static final Logger logger = LoggerFactory.getLogger(ConfDirWriter.class);

	/** 事件通知裡代表主檔的名稱；含斜線，不會與子檔同名 */
	public static final String MAIN = "/main";

	/** 點開頭、.tmp 結尾：nginx include 的 * 與 *.conf 都比對不到 */
	private static final String TEMP_PREFIX = ".nwu-";
	private static final String TEMP_SUFFIX = ".tmp";

	/** 一個子檔；name 是實際寫入的檔名（空格換底線等轉換由呼叫端先做完） */
	public record Entry(String name, String content) {}

	/** HALF：新內容的前半已寫進檔案、後半還沒寫；DONE：該檔已在正式路徑上完整 */
	public enum Event { HALF, DONE }

	/** 寫檔途中的通知；name 是子檔名稱或 {@link #MAIN}。丟出的例外當成那一步失敗 */
	@FunctionalInterface
	public interface Listener {
		void on(Event event, String name) throws IOException;
	}

	/** 檔案動作，預設是真的檔案系統；測試覆寫其中幾個來注入失敗。做不到就丟例外，不可以靜默略過 */
	public static class FileOps {
		/** 在 target 旁邊建一個空的暫時檔並回傳它的路徑；權限照一般建檔 */
		public Path createTemp(Path target) throws IOException {
			return Files.createFile(target.resolveSibling(TEMP_PREFIX + UUID.randomUUID() + TEMP_SUFFIX));
		}

		/** 把 source 的 POSIX 權限套到暫時檔；檔案系統沒有 POSIX 權限時不做事 */
		public void copyPermissions(Path source, Path temp) throws IOException {
			try {
				Files.setPosixFilePermissions(temp, Files.getPosixFilePermissions(source));
			} catch (UnsupportedOperationException e) {
				// Windows 等沒有 POSIX 權限的檔案系統
			}
		}

		/** 只用原子改名換上；不支援就失敗，不先刪再搬 */
		public void moveOver(Path temp, Path target) throws IOException {
			Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		}

		/** 刪除一個項目，資料夾連同內容一起刪；符號連結只刪連結本身 */
		public void delete(Path entry) throws IOException {
			// walkFileTree 預設不跟進連結
			Files.walkFileTree(entry, new SimpleFileVisitor<>() {
				@Override
				public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
					Files.delete(file);
					return FileVisitResult.CONTINUE;
				}

				@Override
				public FileVisitResult postVisitDirectory(Path dir, IOException failure) throws IOException {
					if (failure != null) {
						throw failure;
					}
					Files.delete(dir);
					return FileVisitResult.CONTINUE;
				}
			});
		}

		/** 建資料夾，連同缺少的上層 */
		public void createDir(Path dir) throws IOException {
			Files.createDirectories(dir);
		}
	}

	/** 主檔在建暫時檔、套權限、換上去這三步失敗；正式主檔還是完整的舊內容，可以退回直接覆寫 */
	private static class MainSwapUnavailable extends Exception {
		MainSwapUnavailable(Exception cause) {
			super(cause);
		}
	}

	private final Listener listener;
	private final FileOps ops;

	public ConfDirWriter() {
		this((event, name) -> {}, new FileOps());
	}

	/** 給測試用的接點 */
	public ConfDirWriter(Listener listener, FileOps ops) {
		this.listener = listener;
		this.ops = ops;
	}

	/** 是不是本程式的暫時檔；程式被強制停掉時可能殘留在 conf.d，由下一次寫檔的清除階段刪掉 */
	public static boolean isTempName(String name) {
		return name.startsWith(TEMP_PREFIX) && name.endsWith(TEMP_SUFFIX);
	}

	/** 把 mainFile 與它旁邊的 conf.d 換成這次的內容；entries 依序寫入，名稱重複時後面蓋過前面。失敗一律丟例外 */
	public void write(File mainFile, String mainContent, List<Entry> entries) throws IOException {
		Path main = mainFile.toPath().toAbsolutePath();
		Path confd = main.resolveSibling("conf.d");
		// 要在動任何子檔之前就失敗
		if (Files.exists(main) && !Files.isWritable(main)) {
			throw new IOException("main conf is not writable: " + main);
		}
		createMissingDir(confd);
		Set<String> keep = new HashSet<>();
		for (Entry entry : entries) {
			replaceFile(confd.resolve(entry.name()), entry.name(), entry.content());
			keep.add(entry.name());
		}
		replaceMain(main, mainContent);
		purge(confd, keep, Files.isSymbolicLink(main) ? main.toRealPath() : null);
	}

	private void createMissingDir(Path dir) throws IOException {
		if (Files.isDirectory(dir)) {
			return;
		}
		ops.createDir(dir);
		if (!Files.isDirectory(dir)) {
			throw new IOException("directory was not created: " + dir);
		}
	}

	/** 新內容寫到暫時檔再換上；換上之前失敗時 target 維持原狀，暫時檔當場刪掉 */
	private void replaceFile(Path target, String name, String content) throws IOException {
		Path temp = ops.createTemp(target);
		try {
			writeContent(temp, name, content, StandardOpenOption.WRITE);
			moveOver(temp, target);
		} catch (IOException | RuntimeException | Error e) {
			discard(temp, e);
			throw e;
		}
		listener.on(Event.DONE, name);
	}

	/** 主檔換不上去時退回直接覆寫（例如單獨掛進容器的主檔不能被改名蓋過），這時讀取者可能讀到半份 */
	private void replaceMain(Path main, String content) throws IOException {
		try {
			swapMain(main, content);
		} catch (MainSwapUnavailable e) {
			logger.warn("cannot swap {} atomically, writing it directly: {}", main, e.getCause().toString());
			// 跟進連結；連結懸空時沿連結建立目標
			writeContent(main, MAIN, content, StandardOpenOption.WRITE, StandardOpenOption.CREATE,
					StandardOpenOption.TRUNCATE_EXISTING);
		}
		listener.on(Event.DONE, MAIN);
	}

	/**
	 * 用暫時檔換掉主檔的實體檔，保留連結與 POSIX 權限。寫內容或關檔失敗丟原本的例外，不可以退回：
	 * 直接覆寫會先清空還完整的主檔
	 */
	private void swapMain(Path main, String content) throws IOException, MainSwapUnavailable {
		Path file;
		Path temp;
		try {
			file = Files.isSymbolicLink(main) ? main.toRealPath() : main;
			temp = ops.createTemp(file);
		} catch (IOException | RuntimeException e) {
			throw new MainSwapUnavailable(e);
		}
		try {
			prepareMainTemp(file, temp);
			writeContent(temp, MAIN, content, StandardOpenOption.WRITE);
			try {
				moveOver(temp, file);
			} catch (IOException | RuntimeException e) {
				throw new MainSwapUnavailable(e);
			}
		} catch (MainSwapUnavailable e) {
			// 刪不掉就停在這裡，不退回
			Files.deleteIfExists(temp);
			throw e;
		} catch (IOException | RuntimeException | Error e) {
			discard(temp, e);
			throw e;
		}
	}

	/** 寫內容之前就套好權限，新內容不會短暫被不該讀的人讀到 */
	private void prepareMainTemp(Path file, Path temp) throws MainSwapUnavailable {
		try {
			if (Files.exists(file)) {
				ops.copyPermissions(file, temp);
			}
			// 主檔只靠群組權限可寫時，套上同樣權限的暫時檔（擁有者是自己）反而不能寫
			if (!Files.isWritable(temp)) {
				throw new IOException("temp file is not writable with the permissions of " + file);
			}
		} catch (IOException | RuntimeException e) {
			throw new MainSwapUnavailable(e);
		}
	}

	/** 因為 failure 要停止時刪掉暫時檔；刪不掉就附在 failure 上 */
	private static void discard(Path temp, Throwable failure) {
		try {
			Files.deleteIfExists(temp);
		} catch (IOException e) {
			failure.addSuppressed(e);
		}
	}

	private void writeContent(Path file, String name, String content, OpenOption... options) throws IOException {
		byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
		int half = bytes.length / 2;
		try (OutputStream out = Files.newOutputStream(file, options)) {
			out.write(bytes, 0, half);
			out.flush();
			listener.on(Event.HALF, name);
			out.write(bytes, half, bytes.length - half);
		}
	}

	private void moveOver(Path temp, Path target) throws IOException {
		ops.moveOver(temp, target);
		if (!isGone(temp) || !Files.isRegularFile(target, LinkOption.NOFOLLOW_LINKS)) {
			throw new IOException("file was not moved into place: " + target);
		}
	}

	/**
	 * 刪掉 dir 裡不在清單的檔案與子資料夾，包括以前殘留的暫時檔。
	 * mainEntity 是主檔為連結時的實體檔（不是連結就傳 null），它在 dir 裡時留著，否則主檔會變成懸空連結
	 */
	private void purge(Path dir, Set<String> keep, Path mainEntity) throws IOException {
		List<Path> extras = new ArrayList<>();
		try (DirectoryStream<Path> children = Files.newDirectoryStream(dir)) {
			for (Path child : children) {
				if (!keep.contains(child.getFileName().toString())) {
					extras.add(child);
				}
			}
		} catch (DirectoryIteratorException e) {
			throw e.getCause();
		}
		for (Path extra : extras) {
			if (holds(extra, mainEntity)) {
				if (Files.isDirectory(extra)) {
					purge(extra, Set.of(), mainEntity);
				}
				continue;
			}
			ops.delete(extra);
			if (!isGone(extra)) {
				throw new IOException("entry was not deleted: " + extra);
			}
		}
	}

	/** path 是不是 entity 本身或它的上層資料夾；比對檔案身分，不比字串。path 是連結時一律不算 */
	private static boolean holds(Path path, Path entity) throws IOException {
		if (Files.isSymbolicLink(path)) {
			return false;
		}
		for (Path at = entity; at != null; at = at.getParent()) {
			if (Files.isSameFile(path, at)) {
				return true;
			}
		}
		return false;
	}

	/** 確定不存在才算；查不出來當成還在 */
	private static boolean isGone(Path path) {
		return Files.notExists(path, LinkOption.NOFOLLOW_LINKS);
	}
}
