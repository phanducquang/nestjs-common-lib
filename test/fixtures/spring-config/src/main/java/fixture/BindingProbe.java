package fixture;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.ConfigurationPropertySources;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

/**
 * Binds property sources with Spring's Binder for each case of a JSON file:
 * {"env": {...}, "sources": [{...}], "prefix": "x", "target": "map" | "list" | "integer"}.
 * Sources are listed from highest to lowest priority, below the environment.
 * A case that fails to bind yields {"error": "<exception class>"}.
 */
public class BindingProbe {
  @SuppressWarnings("unchecked")
  public static void main(String[] args) throws Exception {
    var mapper = new ObjectMapper();
    var cases = mapper.readValue(Files.readString(Path.of(args[0])), List.class);
    var results = new ArrayList<Object>();
    for (var item : cases) {
      var spec = (Map<String, Object>) item;
      var env = new StandardEnvironment();
      var sources = env.getPropertySources();
      sources.remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
      sources.remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
      sources.addLast(new SystemEnvironmentPropertySource("systemEnvironment",
          (Map<String, Object>) spec.getOrDefault("env", Map.of())));
      var index = 0;
      for (var source : (List<Map<String, Object>>) spec.get("sources")) {
        sources.addLast(new MapPropertySource("source-" + index++, new LinkedHashMap<>(source)));
      }
      ConfigurationPropertySources.attach(env);
      var binder = Binder.get(env);
      var prefix = (String) spec.get("prefix");
      try {
        var bound = switch ((String) spec.get("target")) {
          case "list" -> binder.bind(prefix, Bindable.listOf(String.class));
          case "integer" -> binder.bind(prefix, Bindable.of(Integer.class));
          default -> binder.bind(prefix, Bindable.mapOf(String.class, Object.class));
        };
        results.add(bound.isBound() ? bound.get() : null);
      } catch (RuntimeException error) {
        results.add(Map.of("error", error.getClass().getSimpleName()));
      }
    }
    System.out.println("FIXTURE_PROBE=" + mapper.writeValueAsString(results));
  }
}
